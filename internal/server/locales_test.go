package server

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

// THE FULL CATALOGS NEED A SESSION; THE PUBLIC ONES DO NOT.
//
// The sign-in page has no session and must still be able to translate itself,
// so /locales/public/ is open. Everything else under /locales/ is gated like
// the app bundle, and a name that is not a catalog is a 404 rather than a way
// into the rest of dist.
func TestLocalesNeedASessionExceptPublic(t *testing.T) {
	dir := t.TempDir()
	for _, f := range []string{"app.js", "locales/de.json", "locales/de-go.json", "locales/public/de.json", "locales/x.txt"} {
		p := filepath.Join(dir, f)
		if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte("{}"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	auth := NewAuth()
	auth.SetLocal(func(tok string) (*Session, bool) { return &Session{}, tok == "good" })
	srv := &Server{auth: auth, web: http.FileServer(http.Dir(dir)), staticDir: dir}
	h := srv.Handler()

	get := func(path, cookie string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		if cookie != "" {
			req.Header.Set("Cookie", cookie)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec
	}

	refused := get("/app.js", "").Code
	if refused == http.StatusOK {
		t.Fatalf("/app.js answered 200 with no session")
	}
	for _, p := range []string{"/locales/de.json", "/locales/de-go.json"} {
		if got := get(p, "").Code; got != refused {
			t.Errorf("%s with no session answered %d, want %d (what /app.js gets)", p, got, refused)
		}
		if got := get(p, "mikrodash_sid=good").Code; got != http.StatusOK {
			t.Errorf("%s with a session answered %d, want 200", p, got)
		}
	}

	pub := get("/locales/public/de.json", "")
	if pub.Code != http.StatusOK {
		t.Errorf("/locales/public/de.json answered %d, want 200", pub.Code)
	}
	if ct := pub.Header().Get("Content-Type"); ct != "application/json" {
		t.Errorf("/locales/public/de.json Content-Type = %q, want application/json", ct)
	}

	for _, p := range []string{"/locales/x.txt", "/locales/de", "/locales/public/x.txt"} {
		if got := get(p, "mikrodash_sid=good").Code; got != http.StatusNotFound {
			t.Errorf("%s answered %d, want 404", p, got)
		}
	}
	// The mux cleans a dot-dot path into a redirect before routing, so the
	// handler itself is asked too: it must refuse the name, not rely on that.
	rec := httptest.NewRecorder()
	srv.localeCatalog("/locales/").ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/locales/../app.js", nil))
	if rec.Code != http.StatusNotFound {
		t.Errorf("/locales/../app.js reached the handler and answered %d, want 404", rec.Code)
	}
	if got := get("/locales/../app.js", "mikrodash_sid=good").Code; got == http.StatusOK {
		t.Errorf("/locales/../app.js answered 200 through the mux")
	}
}
