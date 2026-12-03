package main

import (
	"net/http"
	"os"
	"time"
)

const readinessURL = "http://127.0.0.1:8080/readyz"

func readinessClient(timeout time.Duration) *http.Client {
	return &http.Client{
		Timeout: timeout,
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
}

func isReady(client *http.Client, endpoint string) bool {
	response, err := client.Get(endpoint)
	if err != nil {
		return false
	}
	defer response.Body.Close()
	return response.StatusCode == http.StatusOK
}

func main() {
	if !isReady(readinessClient(3*time.Second), readinessURL) {
		os.Exit(1)
	}
}
