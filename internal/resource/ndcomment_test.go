package resource

import "testing"

// THE ROUTER ADVERTISEMENT FORM HAS NO COMMENT (#172, the operator's decision,
// 2026-12-03). RouterOS 7.25.2 accepts `comment` on /ipv6/nd `add` and `set`
// and stores nothing, so the field, even shown only, was a box that held
// nothing. The advertised-prefix form keeps its comment: /ipv6/nd/prefix
// stores it.
func TestTheRouterAdvertisementFormHasNoComment(t *testing.T) {
	for _, f := range IPv6ND.Fields {
		if f.Name == "comment" || f.ROS == "comment" {
			t.Errorf("the Router Advertisement form has a comment field: %+v", f)
		}
	}
	if f := IPv6NDPrefix.FieldByName("comment"); f == nil || f.Display || f.ROS != "comment" {
		t.Errorf("the advertised-prefix form lost its writable comment: %+v", f)
	}
}
