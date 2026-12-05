package verify

// ONE FUNCTION MAKES SESSIONS (#175).
//
// Two-factor sign-in holds only if every way in passes through the second
// step. `completeSignIn` in internal/server/twofactor_signin.go is where a
// session is minted, after whatever the sign-in needed; a handler that called
// `sessions4Web.Create` itself would sign people in on one factor, and every
// test of that handler would pass, because signing in is what it is meant to
// do. So the call is held to that one function by reading the source.

import (
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestOnlyCompleteSignInMakesASession(t *testing.T) {
	root := repoRoot(t)
	const call = "sessions4Web.Create("
	const home = "func (s *Server) completeSignIn("
	found := 0
	for _, top := range []string{"internal", "cmd"} {
		err := filepath.WalkDir(filepath.Join(root, top), func(path string, d fs.DirEntry, err error) error {
			if err != nil || d.IsDir() || !strings.HasSuffix(path, ".go") {
				return err
			}
			rel, _ := filepath.Rel(root, path)
			if isTestSource(rel) {
				return nil
			}
			b, err := os.ReadFile(path)
			if err != nil {
				return err
			}
			src := string(b)
			for off := 0; ; {
				i := strings.Index(src[off:], call)
				if i < 0 {
					break
				}
				at := off + i
				off = at + len(call)
				found++
				// The enclosing function is the last `func ` before the call.
				fn := strings.LastIndex(src[:at], "\nfunc ")
				if fn < 0 || !strings.HasPrefix(src[fn+1:], home) {
					line := strings.Count(src[:at], "\n") + 1
					t.Errorf("%s:%d calls %s outside completeSignIn - a session made there "+
						"skips the second step of sign-in", rel, line, call)
				}
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	if found == 0 {
		t.Fatal("no call to " + call + " found at all - this scan has broken, or sessions " +
			"are made some other way now and this gate must follow them")
	}
}
