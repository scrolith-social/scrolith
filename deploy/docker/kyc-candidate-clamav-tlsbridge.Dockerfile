# Build the bridge from the exact pinned source staged by the workflow, plus a
# static probe for its existing scanner-aware /readyz endpoint.
FROM --platform=linux/amd64 golang:1.27.5-alpine3.24@sha256:36cfc34f83827376c65008785f9be4be7928cfc9ac6c211f891b5380c15e4f5c AS build
WORKDIR /src
COPY go.mod main.go main_test.go ./
COPY healthcheck/ ./healthcheck/
RUN go version | grep -F 'go1.27.5' && go test -count=1 ./... && go vet ./...
RUN CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -buildvcs=false -ldflags='-s -w' -o /out/clamav-tls-bridge .
RUN CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -buildvcs=false -ldflags='-s -w' -o /out/clamav-readyz-healthcheck ./healthcheck

FROM scratch AS runtime
COPY --from=build /out/clamav-tls-bridge /clamav-tls-bridge
COPY --from=build /out/clamav-readyz-healthcheck /clamav-readyz-healthcheck
USER 65532:65532
EXPOSE 13310 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 CMD ["/clamav-readyz-healthcheck"]
ENTRYPOINT ["/clamav-tls-bridge"]
