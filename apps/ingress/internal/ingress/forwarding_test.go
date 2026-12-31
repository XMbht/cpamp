package ingress

import "testing"

func TestIsHexNumberLabel(t *testing.T) {
	tests := []struct {
		name  string
		value string
		want  bool
	}{
		{name: "empty string", value: "", want: false},
		{name: "bare 0x prefix", value: "0x", want: false},
		{name: "valid lowercase hex", value: "0x1a2f", want: true},
		{name: "valid zero", value: "0x0", want: true},
		{name: "invalid hex char", value: "0x1g", want: false},
		{name: "missing prefix", value: "1a2f", want: false},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := isHexNumberLabel(tc.value); got != tc.want {
				t.Fatalf("isHexNumberLabel(%q) = %v, want %v", tc.value, got, tc.want)
			}
		})
	}
}
