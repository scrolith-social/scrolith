import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const dockerfile = readFileSync(
  resolve(repositoryRoot, 'deploy/docker/frontend.Dockerfile'),
  'utf8',
);
const runInstructions = [];
let currentRunInstruction = '';
let readingRunInstruction = false;

for (const line of dockerfile.split(/\r?\n/)) {
  if (!readingRunInstruction && /^\s*RUN\b/.test(line)) {
    currentRunInstruction = line;
    readingRunInstruction = /\\\s*$/.test(line);
  } else if (readingRunInstruction) {
    currentRunInstruction += `\n${line}`;
    readingRunInstruction = /\\\s*$/.test(line);
  }

  if (currentRunInstruction && !readingRunInstruction) {
    runInstructions.push(currentRunInstruction);
    currentRunInstruction = '';
  }
}

test('frontend runtime uses the pinned Alpine base and signed, hash-pinned Nginx packages', () => {
  assert.match(
    dockerfile,
    /^FROM alpine:3\.24\.4@sha256:0f49f331d9212aff11b932863be4eb01cdf962969aa86dab7d1ee21ac6f5f52b AS runtime$/m,
  );
  assert.doesNotMatch(runInstructions.join('\n'), /\bcd\s+\S+/i);
  assert.match(dockerfile, /apk --repositories-file \/dev\/null add --no-cache/);
  assert.doesNotMatch(dockerfile, /--allow-untrusted|--no-check-certificate/);

  const pinnedPackages = new Map([
    [
      'nginx-1.30.8-r0.apk',
      '2C32E7A8771D468DBB05738779E5DCB992CB46C655F8DB459B509A08DAE9A9FCE942E6321EFE7635E0A43CA1CE9E92C67068E6123C798E8C552F937726DF4949',
    ],
    [
      'pcre2-10.49-r0.apk',
      'F62D0F11946845D5D1D43FF9A14D1ED69CE5601742CD65783D060ACEBF55999A2813A701C794C47FC25FFA0E03B39481302FD2A20EDB22340E672A9F80795C5A',
    ],
    [
      'xz-libs-5.8.4-r0.apk',
      '1B44037E6C5A974B579F17165A61425E1CA9B8B7B4908E8FE03A3C7F993728C2AD7D2E2BB28EEB9BE6DF94FD7870A7EF00BAC72EA5E176A387EF743A1E0EBC71',
    ],
    [
      'libssl3-3.5.10-r0.apk',
      'AAABF6A796C42EBE151492B1AC122A839CDDB44B5C499BDAAEBBB6E9AB11AD744AD43559CD3BE9B8FF57C0A97328819447253B16E1CC7E1F6E7473A24533D616',
    ],
    [
      'libcrypto3-3.5.10-r0.apk',
      '120BF59132E9C31A55BB04CA520621D1A521F3F3936AAA5CCECE9DE4ED43B7E71326DB91B2E5B4CC359E9486B7A526AE0B56BB9971C210CA0371DE8AC7F78E17',
    ],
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
  ]);

  for (const [filename, checksum] of pinnedPackages) {
    assert.match(
      dockerfile,
      new RegExp(`${checksum}\\s+/tmp/${filename.replaceAll('.', '\\.')}`),
      `${filename} must retain its reviewed SHA-512 checksum`,
    );
    assert.match(dockerfile, new RegExp(`/v3\\.24/main/x86_64/${filename.replaceAll('.', '\\.')}`));
    assert.match(dockerfile, new RegExp(`/tmp/${filename.replaceAll('.', '\\.')}`));
    assert.match(
      dockerfile,
      new RegExp(`apk --repositories-file /dev/null add --no-cache[\\s\\S]*?/tmp/${filename.replaceAll('.', '\\.')}`),
      `${filename} must be installed from the verified local APK`,
    );
  }

  assert.match(dockerfile, /apk list -I \| grep -F 'xz-libs-5\.8\.4-r0 '/);
  assert.match(dockerfile, /apk list -I \| grep -F 'libssl3-3\.5\.10-r0 '/);
  assert.match(dockerfile, /apk list -I \| grep -F 'libcrypto3-3\.5\.10-r0 '/);
  assert.match(dockerfile, /apk list -I \| grep -F 'busybox-1\.37\.0-r32 '/);
  assert.match(dockerfile, /apk list -I \| grep -F 'busybox-binsh-1\.37\.0-r32 '/);
  assert.match(dockerfile, /apk list -I \| grep -F 'ssl_client-1\.37\.0-r32 '/);
});

test('Alpine Nginx loads the site config and retains the unprivileged health contract', () => {
  assert.match(
    dockerfile,
    /COPY deploy\/nginx\/frontend\.conf \/etc\/nginx\/http\.d\/default\.conf/,
  );
  assert.match(dockerfile, /ln -sf \/dev\/stdout \/var\/log\/nginx\/access\.log/);
  assert.match(dockerfile, /ln -sf \/dev\/stderr \/var\/log\/nginx\/error\.log/);
  assert.match(dockerfile, /^USER nginx$/m);
  assert.match(dockerfile, /^EXPOSE 8080$/m);
  assert.match(dockerfile, /HEALTHCHECK[\s\S]*?http:\/\/127\.0\.0\.1:8080\//);
  assert.match(dockerfile, /CMD \["nginx", "-g", "daemon off;"\]/);
});
