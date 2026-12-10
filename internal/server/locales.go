package server

import (
	"net/http"
	"regexp"
	"strings"
)

// localeFile is the only shape of name served under /locales/: a language tag,
// optionally with the "-go" suffix of the Go-side catalog, and ".json". It is
// checked before the name reaches the file server, so nothing else in dist
// (a directory listing, a dot-dot, another extension) is reachable from here.
var localeFile = regexp.MustCompile(`^[a-zA-Z-]+(-go)?\.json$`)

// registerLocales serves the translation catalogs the build copied into
// dist/locales. English is bundled into the JavaScript and never served.
//
// The full catalogs are behind a session, like the app bundle they belong to.
// /locales/public/ holds only the sign-in and shared-page strings, which a
// visitor with no session has to be able to fetch.
func (s *Server) registerLocales(mux *http.ServeMux) {
	mux.Handle("/locales/public/", s.localeCatalog("/locales/public/"))
	mux.Handle("/locales/", s.requireSession(s.localeCatalog("/locales/")))
}

func (s *Server) localeCatalog(prefix string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.serveLocale(w, r, prefix, strings.TrimPrefix(r.URL.Path, prefix))
	})
}

// serveLocale serves dist/locales<prefix-relative> name if it has the shape of
// a catalog file, and is the one place that shape is checked: /locales/ and
// the share link's /share/api/locales/ both end here, each after its own
// authorisation.
func (s *Server) serveLocale(w http.ResponseWriter, r *http.Request, prefix, name string) {
	if !localeFile.MatchString(name) {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Cache-Control", "no-cache")
	r = r.Clone(r.Context())
	r.URL.Path = prefix + name
	s.web.ServeHTTP(w, r)
}
