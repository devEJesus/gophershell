package main

import (
	"errors"

	"github.com/zalando/go-keyring"
)

// Passwords and key passphrases are kept in the OS keyring (Windows Credential
// Manager, Secret Service on Linux), never in sessions.json. Entries are keyed
// by session ID.
const keyringService = "goterm"

// savedSecret returns the stored secret, or "" when there is none or the keyring is unavailable.
func savedSecret(s Session) string {
	if !s.SavePassword || s.ID == "" {
		return ""
	}
	secret, err := keyring.Get(keyringService, s.ID)
	if err != nil {
		return ""
	}
	return secret
}

// RememberSecret stores a session's password or key passphrase in the OS keyring.
func (a *App) RememberSecret(sessionID, secret string) error {
	if sessionID == "" || secret == "" {
		return errors.New("nothing to save")
	}
	return keyring.Set(keyringService, sessionID, secret)
}

// ForgetSecret removes a stored secret; a missing entry is not an error.
func (a *App) ForgetSecret(sessionID string) error {
	err := keyring.Delete(keyringService, sessionID)
	if errors.Is(err, keyring.ErrNotFound) {
		return nil
	}
	return err
}
