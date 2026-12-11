package main

import (
	"io"

	"golang.org/x/crypto/ssh"
)

// startAgentForwarding answers the server's requests for the local ssh-agent
// (ssh -A): each "auth-agent@openssh.com" channel is joined to a new
// connection to the agent. It returns notices for the terminal.
func (sc *sharedClient) startAgentForwarding() []string {
	if !agentAvailable() {
		return []string{"! Agent forwarding is on, but no ssh-agent is running."}
	}
	chans := sc.HandleChannelOpen("auth-agent@openssh.com")
	if chans == nil {
		return nil // already set up for this client
	}
	sc.forwardAgent = true
	go func() {
		for nch := range chans {
			go serveAgentChannel(nch)
		}
	}()
	return []string{"Agent forwarding: the server can use your ssh-agent keys while connected."}
}

func serveAgentChannel(nch ssh.NewChannel) {
	local, err := dialAgent()
	if err != nil {
		nch.Reject(ssh.ConnectionFailed, err.Error())
		return
	}
	ch, reqs, err := nch.Accept()
	if err != nil {
		local.Close()
		return
	}
	go ssh.DiscardRequests(reqs)
	go func() {
		io.Copy(local, ch)
		local.Close()
	}()
	io.Copy(ch, local)
	ch.Close()
}
