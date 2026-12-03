package collect

import (
	"sync"

	"mikrodash/internal/routeros"
)

// IPv6Probe answers "has the operator turned IPv6 off on this router", read
// once per connection. The Firewall page, the generated pages' IPv6 tabs, the
// IPv6 connection table and the Routing collector ask it (#172), each through
// its own instance, so each costs one read per connection and only once it has
// an IPv6 read to make.
//
// ── WHY THIS AND NOT A ROW COUNT ────────────────────────────────────────────
//
// A page hides its IPv6 tab on a router that does not do IPv6, and the obvious
// test, "are there any v6 rows", is wrong. Measured on RouterOS 7.24: the
// `/ipv6/firewall/*` menus answer with zero rows and NO trap on a router with no
// v6 rules, and there is no separate `ipv6` package any more to be absent. So a
// row count cannot tell "IPv6 is off" from "nobody has added one yet", and
// hiding a tab on an empty table would hide it exactly when somebody wants to
// add their first row.
//
// `/ipv6/settings disable-ipv6` is the operator actually turning IPv6 off, which
// is the question the tab is asking. One read, cached for the connection: it
// changes about once a year, and re-reading it per poll would spend a channel on
// nothing.
type IPv6Probe struct {
	mu       sync.Mutex
	probed   bool
	disabled *bool
}

// Probe reads `/ipv6/settings` unless this connection already has an answer.
// It reports whether the answer changed, so a caller re-sends its payload only
// then.
func (p *IPv6Probe) Probe(ros Reader) bool {
	p.mu.Lock()
	done := p.probed
	p.mu.Unlock()
	if done {
		return false
	}

	rows, err := ros.Do(routeros.Cmd{
		Path: "/ipv6/settings/print",
		Args: []string{"=.proplist=disable-ipv6"},
	})

	// LATCH ONLY ON AN ANSWER. Latching unconditionally was wrong and live
	// verification is what caught it: a page can be opened before the session
	// has a connection, `Do` returns "routeros: not connected", and latching
	// there meant the probe NEVER ran again. The tab stayed hidden for the life
	// of the connection, on a router that does IPv6 perfectly well.
	//
	// BUT A ROUTER THAT SAYS IT HAS NO SUCH MENU HAS ANSWERED. A menu the router
	// refuses or does not have is latched for the connection (Reset clears it),
	// with the family left unknown, which keeps the tab shown.
	if err != nil && menuGone(err) {
		p.mu.Lock()
		p.probed = true
		p.mu.Unlock()
		return false
	}
	if err != nil || len(rows) == 0 {
		return false
	}
	v := boolOf(rows[0]["disable-ipv6"])
	p.mu.Lock()
	p.probed = true
	p.disabled = &v
	p.mu.Unlock()
	return true
}

// Disabled is the answer: true when IPv6 is off, false when it is on, nil when
// it is not known (not read yet, or the router did not say).
func (p *IPv6Probe) Disabled() *bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.disabled
}

// Off reports that the router has said IPv6 is off. Unknown is not off.
func (p *IPv6Probe) Off() bool {
	d := p.Disabled()
	return d != nil && *d
}

// Reset forgets the answer. Called on a new connection: a router can gain or
// lose IPv6 while we are away, and a cached answer would outlive the fact.
func (p *IPv6Probe) Reset() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.probed, p.disabled = false, nil
}
