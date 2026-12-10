package server

// The Agent Overview card on a share (the operator's ruling of 2026-11-20):
// shown on a shared Dashboard and as a card link, while the AI Agent page
// itself is never shared.
//
// ── WRITTEN FROM THE SHARED PAGES ONLY ──────────────────────────────────────
//
// A signed-in viewer's line is written from what that viewer's grants let
// them read. A share has no viewer, so its line is written from what the
// share may show: the observations of shared pages only (pages.IsShareable),
// for the share's own router. The line can never mention anything the share
// could not show. It uses the same writer as the signed-in card
// (overviewWrite), with its prompt, budget, checks and retries.
//
// ── WHAT IT COSTS ───────────────────────────────────────────────────────────
//
// Every line is a billable request. A share writes at most one line per link,
// router and language per configured interval, cached under the link, so a
// link's viewers in one language share it. With only aiLanguages codes
// accepted (ten, English included) that is at most ten per link and router
// per interval: a viewer who switches language and then reconnects, or makes
// the card start again, is written a line in the new language at once. A
// language change on its own never asks the model (setLang). It runs only while the card is on a share's screen and the
// AI overview is switched on in Settings, and a share can never force a fresh
// line (no `ai:overview:refresh` handler exists on the share socket). A
// failure sends nothing: an endpoint's error text is not a share's to read.

import (
	"time"

	"mikrodash/internal/pages"
	"mikrodash/internal/store"
)

// agentLineLocked starts or stops this share's overview line. Called with
// sc.mu held.
func (sc *shareConn) agentLineLocked(on bool) {
	if !on {
		if sc.agentStop != nil {
			close(sc.agentStop)
			sc.agentStop = nil
		}
		return
	}
	if sc.agentStop != nil {
		return
	}
	stop := make(chan struct{})
	sc.agentStop = stop
	go func() {
		for {
			t := time.NewTimer(sc.agentTick())
			select {
			case <-stop:
				t.Stop()
				return
			case <-t.C:
			}
		}
	}()
}

// setLang records the viewer's language (`ui:lang`) and, when it changed
// while the line is running, shows the line already cached for the new one.
// It never asks the model and never wakes the loop, so switching language
// alone neither buys a fresh line nor cuts a retry short: the new language is
// written at the tick already due, or when the loop next starts (a reconnect,
// the card shown again). The bound is one line per link, router and language
// per interval, so at most ten per link and router.
func (sc *shareConn) setLang(lang string) {
	sc.mu.Lock()
	changed := sc.lang != lang
	sc.lang = lang
	running := sc.agentStop != nil
	sc.mu.Unlock()
	if !changed || !running {
		return
	}
	if settings, interval, key, ok := sc.agentReady(); ok {
		sc.srv.overviewReplay(settings, interval, key, lang, sc.agentSend)
	}
}

// agentTick writes or replays one line, and returns when the next is due.
func (sc *shareConn) agentTick() time.Duration {
	settings, interval, key, ok := sc.agentReady()
	if !ok {
		return interval
	}
	sc.mu.Lock()
	rs, lang := sc.rs, sc.lang
	sc.mu.Unlock()
	return sc.srv.overviewWrite(settings, interval, key, lang, false, rs,
		pages.IsShareable, sc.agentSend, func(string) {})
}

// agentReady is the settings, interval and cache key for this share's line,
// or ok false, with the interval to wait, when none may be shown.
func (sc *shareConn) agentReady() (settings store.Settings, interval time.Duration, key string, ok bool) {
	sc.mu.Lock()
	rs, rid, linkID := sc.rs, sc.routerID, sc.linkID
	sc.mu.Unlock()
	s := sc.srv
	if s.store == nil || rs == nil || rid == "" {
		return nil, overviewDefaultInterval, "", false
	}
	settings, err := s.mergedSettings()
	if err != nil {
		return nil, overviewDefaultInterval, "", false
	}
	interval = overviewIntervalOf(settings)
	if enabled, _ := settings["aiOverviewEnabled"].(bool); !enabled || !store.AIReady(settings) {
		return nil, interval, "", false
	}
	return settings, interval, "share|" + linkID + "|" + rid, true
}

// agentSend sends a line to this share. The card reads text, error, at and
// color; the model's name is not a share's (sharelink's card fields drop it
// from a card link anyway).
func (sc *shareConn) agentSend(p map[string]any) {
	delete(p, "model")
	EvAIOverview.Send(sc.srv.hub, sc.inner.c, p)
}
