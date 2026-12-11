package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/x509"
	"errors"
	"fmt"

	"github.com/kayrus/putty"
	"golang.org/x/crypto/ssh"
)

// errWrongPassphrase tells the frontend to ask for the key passphrase again.
var errWrongPassphrase = errors.New("wrong passphrase")

// parsePrivateKey reads an OpenSSH or PEM private key, or a PuTTY .ppk key
// (format 2 or 3). An encrypted key without a passphrase returns
// errPassphraseRequired; a wrong passphrase returns errWrongPassphrase.
func parsePrivateKey(data []byte, passphrase string) (ssh.Signer, error) {
	if bytes.HasPrefix(bytes.TrimSpace(data), []byte("PuTTY-User-Key-File-")) {
		return parsePuTTYKey(data, passphrase)
	}
	signer, err := ssh.ParsePrivateKey(data)
	var missing *ssh.PassphraseMissingError
	if !errors.As(err, &missing) {
		return signer, err
	}
	if passphrase == "" {
		return nil, errPassphraseRequired
	}
	signer, err = ssh.ParsePrivateKeyWithPassphrase(data, []byte(passphrase))
	if errors.Is(err, x509.IncorrectPasswordError) {
		return nil, errWrongPassphrase
	}
	return signer, err
}

func parsePuTTYKey(data []byte, passphrase string) (ssh.Signer, error) {
	key, err := putty.New(data)
	if err != nil {
		return nil, fmt.Errorf("read PuTTY key: %w", err)
	}
	encrypted := key.Encryption != "none"
	if encrypted && passphrase == "" {
		return nil, errPassphraseRequired
	}
	raw, err := key.ParseRawPrivateKey([]byte(passphrase))
	if err != nil {
		// A wrong passphrase decrypts to garbage, which fails the key's MAC check.
		if encrypted {
			return nil, errWrongPassphrase
		}
		return nil, fmt.Errorf("read PuTTY key: %w", err)
	}
	if k, ok := raw.(*ed25519.PrivateKey); ok {
		raw = *k // ssh wants the value form
	}
	return ssh.NewSignerFromKey(raw)
}
