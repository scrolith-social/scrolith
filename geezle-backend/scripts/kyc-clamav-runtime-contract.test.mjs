import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const dockerfile = readFileSync(
  resolve(repositoryRoot, 'geezle-backend/deploy/clamav/Dockerfile'),
  'utf8',
);

test('ClamAV uses the reviewed immutable upstream image with fixed base packages', () => {
  assert.match(
    dockerfile,
    /^FROM clamav\/clamav:1\.4\.7@sha256:854da67394465b68afb26408a33110cadfaa92c0e35615846d8b8ffe7a66630d AS clamav_upstream$/m,
  );
  assert.match(dockerfile, /^FROM scratch$/m);
  assert.match(dockerfile, /^COPY --from=clamav_upstream \/ \/$/m);
  assert.match(
    dockerfile,
    /^RUN chown -R clamav:clamav \/var\/lib\/clamav \/var\/log\/clamav \\\n    && chown root:shadow \/etc\/shadow \/etc\/shadow-$/m,
  );
  assert.match(dockerfile, /apk list -I \| grep -F 'brotli-libs-1\.2\.1-r0 '/);
  assert.doesNotMatch(dockerfile, /clamav\/clamav:(?:latest|1\.4\.7)\s/m);
  assert.doesNotMatch(dockerfile, /--allow-untrusted|--no-check-certificate|--force-broken-world/);
  assert.match(dockerfile, /apk --repositories-file \/dev\/null add --no-cache/);
});

test('ClamAV APKs are pinned to official Alpine v3.24 artifacts and signature checked', () => {
  const packages = new Map([
    [
      'busybox-1.37.0-r32.apk',
      '4879E4E5DA49448FB75283DBC78CAE3B02457ED66D662C1BE86DA322F6059288496D0F7EE8F04B2C6CEA2A821E7CBD2F748C68B77B9049856134997DAF1FF203',
    ],
    [
      'busybox-binsh-1.37.0-r32.apk',
      '2B01D3E21109D73AC5DDB718CA6CBB7A1C92F82128E09DB711B63CA076CA374CEBDD2DD38881198D61BA13BCE7612F4ECBD25E050BBEFFE5FD9005465A18E6F6',
    ],
    [
      'ssl_client-1.37.0-r32.apk',
      '00BC11C55E69C16C7BCF2738AC3D69B6F0C65FF70B898E8CE2BCDC6AAD0705DFE5342290729D66E896295D55A4BFC0CFB31BD5ECC979A9A23654B95EFA5A941F',
    ],
    [
      'libssl3-3.5.10-r0.apk',
      'AAABF6A796C42EBE151492B1AC122A839CDDB44B5C499BDAAEBBB6E9AB11AD744AD43559CD3BE9B8FF57C0A97328819447253B16E1CC7E1F6E7473A24533D616',
    ],
    [
      'libcrypto3-3.5.10-r0.apk',
      '120BF59132E9C31A55BB04CA520621D1A521F3F3936AAA5CCECE9DE4ED43B7E71326DB91B2E5B4CC359E9486B7A526AE0B56BB9971C210CA0371DE8AC7F78E17',
    ],
  ]);

  for (const [filename, checksum] of packages) {
    const escaped = filename.replaceAll('.', '\\.');
    const packageName = filename.slice(0, -4).replaceAll('.', '\\.');
    assert.match(
      dockerfile,
      new RegExp(`https://dl-cdn\\.alpinelinux\\.org/alpine/v3\\.24/main/x86_64/${escaped}`),
      `${filename} must come from the official pinned Alpine branch and architecture`,
    );
    assert.match(
      dockerfile,
      new RegExp(`${checksum}\\s+/tmp/${escaped}`),
      `${filename} must retain its verified SHA-512`,
    );
    assert.match(
      dockerfile,
      new RegExp(`apk --repositories-file /dev/null add --no-cache[\\s\\S]*?/tmp/${escaped}`),
      `${filename} must be installed as a local archive so apk verifies its signature`,
    );
    assert.match(
      dockerfile,
      new RegExp(`apk list -I \\| grep -F '${packageName} '`),
      `${filename} must have an installed-version assertion`,
    );
    assert.match(dockerfile, new RegExp(`/tmp/${escaped}`));
  }

  assert.match(dockerfile, /test "\$\(apk --print-arch\)" = "x86_64"/);
});

test('ClamAV TCP startup retains upstream OCI runtime metadata and one functional health check', () => {
  assert.equal((dockerfile.match(/^\s*HEALTHCHECK\b/gm) ?? []).length, 1);
  assert.ok(
    dockerfile.includes('HEALTHCHECK --interval=30s --timeout=30s --start-period=6m --retries=3 CMD ["/bin/sh", "-ec", "echo PING | nc -w 5 127.0.0.1 3310 | grep -qx PONG"]'),
    'the health check must use the verified IPv4 loopback PING/PONG endpoint',
  );
  assert.doesNotMatch(dockerfile, /CMD clamdcheck\.sh/);
  assert.match(dockerfile, /^ENV PATH=\/usr\/local\/sbin:\/usr\/local\/bin:\/usr\/sbin:\/usr\/bin:\/sbin:\/bin$/m);
  assert.match(dockerfile, /^ENV TZ=Etc\/UTC$/m);
  assert.match(dockerfile, /^WORKDIR \/$/m);
  assert.match(dockerfile, /^LABEL maintainer="ClamAV bugs <clamav-bugs@external\.cisco\.com>"$/m);
  assert.match(dockerfile, /^EXPOSE 3310\/tcp 7357\/tcp$/m);
  assert.match(dockerfile, /TCPSocket 3310/);
  assert.match(dockerfile, /TCPAddr 0\.0\.0\.0/);
  assert.match(dockerfile, /sed -i .* \/etc\/clamav\/clamd\.conf/);
  assert.match(dockerfile, /grep -Fqx 'TCPSocket 3310'/);
  assert.ok(dockerfile.includes("sed -i 's/^#TCPAddr 0[.]0[.]0[.]0$/TCPAddr 0.0.0.0/'"));
  assert.match(dockerfile, /grep -Fqx 'TCPAddr 0\.0\.0\.0'/);
  assert.match(dockerfile, /^USER clamav$/m);
  assert.match(dockerfile, /^ENTRYPOINT \["\/init-unprivileged"\]$/m);
  assert.doesNotMatch(dockerfile, /^CMD\b/m);
  assert.doesNotMatch(dockerfile, /freshclam --stdout \|\| true/);
});
