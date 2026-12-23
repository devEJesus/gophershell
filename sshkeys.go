package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/rsa"
	"encoding/pem"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"

	"golang.org/x/crypto/ssh"
)

// KeyInfo is a key pair in ~/.ssh as the keys window shows it.
type KeyInfo struct {
	Path        string `json:"path"` // the private key file
	Name        string `json:"name"`
	Type        string `json:"type"` // "ed25519", "rsa", "ecdsa"...
	Fingerprint string `json:"fingerprint"`
	Comment     string `json:"comment"`
	Encrypted   bool   `json:"encrypted"`
	PublicKey   string `json:"publicKey"` // one authorized_keys line
}

// KeyRequest asks for a new key pair.
type KeyRequest struct {
	Name       string `json:"name"` // file name in ~/.ssh, default id_<type>
	Type       string `json:"type"` // "ed25519" (default) or "rsa" (4096 bits)
	Comment    string `json:"comment"`
	Passphrase string `json:"passphrase"`
}

var keyFileName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)

func sshDir() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, ".ssh"), nil
}

// defaultKeyComment is "user@host" of this computer, like ssh-keygen's.
func defaultKeyComment() string {
	user := os.Getenv("USER")
	if user == "" {
		user = os.Getenv("USERNAME")
	}
	host, _ := os.Hostname()
	switch {
	case user != "" && host != "":
		return user + "@" + host
	case user != "":
		return user
	}
	return "gophershell"
}

// GenerateKey creates a key pair in ~/.ssh: the private key (mode 0600,
// encrypted when a passphrase is given) and name.pub. It never overwrites a file.
func (a *App) GenerateKey(req KeyRequest) (KeyInfo, error) {
	dir, err := sshDir()
	if err != nil {
		return KeyInfo{}, err
	}
	if req.Type != "rsa" {
		req.Type = "ed25519"
	}
	req.Name = strings.TrimSpace(req.Name)
	if req.Name == "" {
		req.Name = "id_" + req.Type
	}
	if !keyFileName.MatchString(req.Name) || strings.HasSuffix(req.Name, ".pub") {
		return KeyInfo{}, errors.New("the file name may use letters, digits, dots, dashes and underscores, and must not end in .pub")
	}
	req.Comment = strings.TrimSpace(req.Comment)
	if req.Comment == "" {
		req.Comment = defaultKeyComment()
	}
	if strings.ContainsAny(req.Comment, "\r\n") {
		return KeyInfo{}, errors.New("the comment must be one line")
	}

	path := filepath.Join(dir, req.Name)
	for _, p := range []string{path, path + ".pub"} {
		if _, err := os.Lstat(p); err == nil {
			return KeyInfo{}, fmt.Errorf("%s already exists; pick another name (an existing key is never overwritten)", p)
		}
	}

	var priv any
	switch req.Type {
	case "rsa":
		priv, err = rsa.GenerateKey(rand.Reader, 4096)
	default:
		_, priv, err = ed25519.GenerateKey(rand.Reader)
	}
	if err != nil {
		return KeyInfo{}, err
	}
	var block *pem.Block
	if req.Passphrase != "" {
		block, err = ssh.MarshalPrivateKeyWithPassphrase(priv, req.Comment, []byte(req.Passphrase))
	} else {
		block, err = ssh.MarshalPrivateKey(priv, req.Comment)
	}
	if err != nil {
		return KeyInfo{}, err
	}
	signer, err := ssh.NewSignerFromKey(priv)
	if err != nil {
		return KeyInfo{}, err
	}
	pub := strings.TrimSpace(string(ssh.MarshalAuthorizedKey(signer.PublicKey()))) + " " + req.Comment

	if err := os.MkdirAll(dir, 0o700); err != nil {
		return KeyInfo{}, err
	}
	// O_EXCL: a key that appeared since the check above is not overwritten either.
	if err := writeNewFile(path, pem.EncodeToMemory(block), 0o600); err != nil {
		return KeyInfo{}, err
	}
	if err := writeNewFile(path+".pub", []byte(pub+"\n"), 0o644); err != nil {
		os.Remove(path)
		return KeyInfo{}, err
	}
	return KeyInfo{
		Path: path, Name: req.Name, Type: keyTypeName(signer.PublicKey()), Comment: req.Comment,
		Fingerprint: ssh.FingerprintSHA256(signer.PublicKey()), Encrypted: req.Passphrase != "", PublicKey: pub,
	}, nil
}

func writeNewFile(path string, data []byte, mode os.FileMode) error {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, mode)
	if err != nil {
		return err
	}
	if _, err := f.Write(data); err != nil {
		f.Close()
		os.Remove(path)
		return err
	}
	return f.Close()
}

func keyTypeName(k ssh.PublicKey) string {
	switch k.Type() {
	case ssh.KeyAlgoED25519:
		return "ed25519"
	case ssh.KeyAlgoRSA:
		return "rsa"
	case ssh.KeyAlgoECDSA256, ssh.KeyAlgoECDSA384, ssh.KeyAlgoECDSA521:
		return "ecdsa"
	case ssh.KeyAlgoDSA:
		return "dsa"
	}
	return k.Type()
}

// ListKeys lists the key pairs in ~/.ssh: every name.pub that has a private key
// file next to it.
func (a *App) ListKeys() ([]KeyInfo, error) {
	dir, err := sshDir()
	if err != nil {
		return nil, err
	}
	entries, err := os.ReadDir(dir)
	if errors.Is(err, os.ErrNotExist) {
		return []KeyInfo{}, nil
	}
	if err != nil {
		return nil, err
	}
	keys := []KeyInfo{}
	for _, e := range entries {
		name, ok := strings.CutSuffix(e.Name(), ".pub")
		if !ok || e.IsDir() {
			continue
		}
		privPath := filepath.Join(dir, name)
		private, err := os.ReadFile(privPath)
		if err != nil {
			continue // a public key alone cannot log in
		}
		line, err := os.ReadFile(filepath.Join(dir, e.Name()))
		if err != nil {
			continue
		}
		pub, comment, _, _, err := ssh.ParseAuthorizedKey(line)
		if err != nil {
			continue
		}
		_, perr := ssh.ParseRawPrivateKey(private)
		var missing *ssh.PassphraseMissingError
		keys = append(keys, KeyInfo{
			Path: privPath, Name: name, Type: keyTypeName(pub), Comment: comment,
			Fingerprint: ssh.FingerprintSHA256(pub), Encrypted: errors.As(perr, &missing),
			PublicKey: strings.TrimSpace(string(line)),
		})
	}
	sort.Slice(keys, func(i, j int) bool { return keys[i].Name < keys[j].Name })
	return keys, nil
}

// installScript adds the key to ~/.ssh/authorized_keys unless it is there, and
// prints "added" or "present". It runs under sh -c, so a login shell such as fish does not matter.
const installScript = `umask 077; mkdir -p ~/.ssh; touch ~/.ssh/authorized_keys; chmod 700 ~/.ssh; chmod 600 ~/.ssh/authorized_keys; ` +
	`if grep -qxF -- %[1]s ~/.ssh/authorized_keys; then echo present; else ` +
	`if [ -s ~/.ssh/authorized_keys ] && [ -n "$(tail -c1 ~/.ssh/authorized_keys)" ]; then echo >> ~/.ssh/authorized_keys; fi; ` +
	`printf '%%s\n' %[1]s >> ~/.ssh/authorized_keys && echo added; fi`

// InstallKey adds the public key of the key pair at keyPath (a file in ~/.ssh)
// to the server's authorized_keys over an open connection, like ssh-copy-id.
// It returns "added" or "present" (it was there already).
func (a *App) InstallKey(connID, keyPath string) (string, error) {
	dir, err := sshDir()
	if err != nil {
		return "", err
	}
	if filepath.Dir(filepath.Clean(keyPath)) != dir {
		return "", errors.New("only keys in " + dir + " can be installed")
	}
	data, err := os.ReadFile(filepath.Clean(keyPath) + ".pub")
	if err != nil {
		return "", fmt.Errorf("read the public key: %w", err)
	}
	line := strings.TrimSpace(string(data))
	if _, _, _, rest, err := ssh.ParseAuthorizedKey([]byte(line)); err != nil || len(rest) != 0 || strings.ContainsAny(line, "\r\n") {
		return "", errors.New("the .pub file must hold exactly one public key")
	}
	command := "sh -c " + shellQuote(fmt.Sprintf(installScript, shellQuote(line)))
	res, err := a.RunCommand(connID, command)
	if err != nil {
		return "", err
	}
	out := strings.TrimSpace(res.Stdout)
	if res.Error != "" || res.Exit != 0 || (out != "added" && out != "present") {
		msg := strings.TrimSpace(res.Stderr)
		if msg == "" {
			msg = res.Error
		}
		if msg == "" {
			msg = fmt.Sprintf("the server's shell answered %q with exit status %d", out, res.Exit)
		}
		return "", errors.New("could not install the key: " + msg)
	}
	return out, nil
}

// shellQuote quotes text for a POSIX shell.
func shellQuote(text string) string {
	return "'" + strings.ReplaceAll(text, "'", `'\''`) + "'"
}
