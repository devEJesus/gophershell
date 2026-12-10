package main

import (
	"errors"

	"github.com/zalando/go-keyring"
)

// Passwords and key passphrases are kept in the OS keyring (Windows Credential
// Manager, Secret Service on Linux), never in sessions.json. Entries are keyed
// by session ID.
const keyringService = "gophershell"

// legacyKeyringService is the service name used before the rename (goterm, v0.1).
const legacyKeyringService = "goterm"

// savedSecret returns the stored secret, or "" when there is none or the keyring is unavailable.
func savedSecret(s Session) string {
	if !s.SavePassword || s.ID == "" {
		return ""
	}
	if secret, err := keyring.Get(keyringService, s.ID); err == nil {
		return secret
	}
	// Saved by goterm v0.1: move it to the new service name.
	secret, err := keyring.Get(legacyKeyringService, s.ID)
	if err != nil {
		return ""
	}
	if keyring.Set(keyringService, s.ID, secret) == nil {
		_ = keyring.Delete(legacyKeyringService, s.ID)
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
	_ = keyring.Delete(legacyKeyringService, sessionID)
	err := keyring.Delete(keyringService, sessionID)
	if errors.Is(err, keyring.ErrNotFound) {
		return nil
	}
	return err
}
