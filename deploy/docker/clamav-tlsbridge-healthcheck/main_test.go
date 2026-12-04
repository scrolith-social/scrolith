package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestIsReadyUsesTheScannerAwareReadinessStatus(t *testing.T) {
	tests := []struct {
		name string
		code int
		want bool
	}{
		{name: "ready", code: http.StatusOK, want: true},
		{name: "scanner unavailable", code: http.StatusServiceUnavailable, want: false},
		{name: "redirect is not followed", code: http.StatusTemporaryRedirect, want: false},
	}
	for _, testCase := range tests {
		t.Run(testCase.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(testCase.code)
			}))
			defer server.Close()
			if got := isReady(readinessClient(time.Second), server.URL); got != testCase.want {
				t.Fatalf("isReady() = %v, want %v", got, testCase.want)
			}
		})
	}
}

func TestIsReadyFailsClosedOnTimeout(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		<-r.Context().Done()
	}))
	defer server.Close()

	if isReady(readinessClient(20*time.Millisecond), server.URL) {
		t.Fatal("a timed-out readiness request must fail")
	}
}
