package main

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ed25519"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"fmt"
	"strings"
	"testing"

	"golang.org/x/crypto/ssh"
)

func sshString(b []byte) []byte {
	out := binary.BigEndian.AppendUint32(nil, uint32(len(b)))
	return append(out, b...)
}

func base64Lines(b []byte) (int, string) {
	s := base64.StdEncoding.EncodeToString(b)
	var lines []string
	for len(s) > 64 {
		lines, s = append(lines, s[:64]), s[64:]
	}
	lines = append(lines, s)
	return len(lines), strings.Join(lines, "\n")
}

// makePPK writes an ed25519 key in PuTTY's format 2, encrypted with
// aes256-cbc when passphrase is set, the way PuTTYgen does.
func makePPK(t *testing.T, priv ed25519.PrivateKey, passphrase string) []byte {
	t.Helper()
	algo, comment := "ssh-ed25519", "test key"
	public := append(sshString([]byte(algo)), sshString(priv.Public().(ed25519.PublicKey))...)
	private := sshString(priv.Seed())
	encryption := "none"
	if passphrase != "" {
		encryption = "aes256-cbc"
		pad := aes.BlockSize - len(private)%aes.BlockSize
		private = append(private, bytes.Repeat([]byte{0}, pad)...)
	}

	macKey := sha1.Sum([]byte("putty-private-key-file-mac-key" + passphrase))
	mac := hmac.New(sha1.New, macKey[:])
	for _, field := range [][]byte{[]byte(algo), []byte(encryption), []byte(comment), public, private} {
		mac.Write(sshString(field))
	}
	sum := mac.Sum(nil)

	if passphrase != "" {
		k0 := sha1.Sum(append([]byte{0, 0, 0, 0}, passphrase...))
		k1 := sha1.Sum(append([]byte{0, 0, 0, 1}, passphrase...))
		block, err := aes.NewCipher(append(k0[:], k1[:]...)[:32])
		if err != nil {
			t.Fatal(err)
		}
		cipher.NewCBCEncrypter(block, make([]byte, aes.BlockSize)).CryptBlocks(private, private)
	}
	pubN, pubLines := base64Lines(public)
	privN, privLines := base64Lines(private)
	return []byte(fmt.Sprintf("PuTTY-User-Key-File-2: %s\nEncryption: %s\nComment: %s\nPublic-Lines: %d\n%s\nPrivate-Lines: %d\n%s\nPrivate-MAC: %s\n",
		algo, encryption, comment, pubN, pubLines, privN, privLines, hex.EncodeToString(sum)))
}

func TestParsePrivateKey(t *testing.T) {
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	want, _ := ssh.NewPublicKey(priv.Public())
	check := func(name string, data []byte, passphrase string, wantErr error) {
		t.Helper()
		signer, err := parsePrivateKey(data, passphrase)
		if wantErr != nil {
			if !errors.Is(err, wantErr) {
				t.Errorf("%s: err = %v, want %v", name, err, wantErr)
			}
			return
		}
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if !bytes.Equal(signer.PublicKey().Marshal(), want.Marshal()) {
			t.Errorf("%s: wrong key", name)
		}
	}

	plainPPK := makePPK(t, priv, "")
	check("ppk", plainPPK, "", nil)
	encPPK := makePPK(t, priv, "hunter2")
	check("encrypted ppk, no passphrase", encPPK, "", errPassphraseRequired)
	check("encrypted ppk, wrong passphrase", encPPK, "nope", errWrongPassphrase)
	check("encrypted ppk", encPPK, "hunter2", nil)

	block, err := ssh.MarshalPrivateKeyWithPassphrase(priv, "", []byte("hunter2"))
	if err != nil {
		t.Fatal(err)
	}
	encOpenSSH := pem.EncodeToMemory(block)
	check("encrypted openssh, no passphrase", encOpenSSH, "", errPassphraseRequired)
	check("encrypted openssh, wrong passphrase", encOpenSSH, "nope", errWrongPassphrase)
	check("encrypted openssh", encOpenSSH, "hunter2", nil)
}
