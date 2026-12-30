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

// SessionSecret returns the saved password of a remote desktop session, or "".
// The RDP client runs in the window, so the window needs it. SSH secrets are
// never handed to the window.
func (a *App) SessionSecret(id string) (string, error) {
	list, err := a.ListSessions()
	if err != nil {
		return "", err
	}
	for _, s := range list {
		if s.ID == id && s.Protocol == protocolRDP {
			return savedSecret(s), nil
		}
	}
	return "", nil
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
