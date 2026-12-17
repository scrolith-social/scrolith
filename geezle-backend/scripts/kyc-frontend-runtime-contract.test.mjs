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
      'nginx-1.30.9-r0.apk',
      '632064E280C9998C065DF08C5EA5D608674B16068BC40AEE64668325B08B254AEF6A66755CDB5F1501988D999332987CB2C5FF57E983A525748D48EE43E38AB0',
    ],
    [
      'pcre2-10.49-r0.apk',
      'F62D0F11946845D5D1D43FF9A14D1ED69CE5601742CD65783D060ACEBF55999A2813A701C794C47FC25FFA0E03B39481302FD2A20EDB22340E672A9F80795C5A',
    ],
    [
      'xz-libs-5.8.5-r0.apk',
      'EDF7E8F77611D6EAA4C05495A00A50DDEB8BB0797B2945AC1EEDDAD451C978E2AE1BBD1C5003B85BBB2885B3C910A34831CDD0298BE65E0D012CEBE7A8639E41',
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
      'busybox-1.37.0-r34.apk',
      '26A8A3E17E45528C1C42C99317F604E44073B1B158C8C921A1D89A50E242079A0C65921B3D072EE293D3699C31ACC1C632E808529A1D9BE1E91748BC73931D0F',
    ],
    [
      'busybox-binsh-1.37.0-r34.apk',
      'E9F54A6ECDCA0D1F1C9DAA4C6DE9180D6C3B8B2838938AD28CB17A5A854044EF2DC147614455B1177384BF2935C8CD26BEF41B1240582CFDF192643F8EFBB1BE',
    ],
    [
      'ssl_client-1.37.0-r34.apk',
      '79DFDC2D06243DDFCE41842DA2263340DA08395B2160A02C155BB5D041941F3D9B0279ACFF5CF7DC49EB977A18017CA28CFF60106748F3AC9B4DB5ECA2554CF7',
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

  assert.match(dockerfile, /apk list -I \| grep -F 'xz-libs-5\.8\.5-r0 '/);
  assert.match(dockerfile, /apk list -I \| grep -F 'libssl3-3\.5\.10-r0 '/);
  assert.match(dockerfile, /apk list -I \| grep -F 'libcrypto3-3\.5\.10-r0 '/);
  assert.match(dockerfile, /apk list -I \| grep -F 'busybox-1\.37\.0-r34 '/);
  assert.match(dockerfile, /apk list -I \| grep -F 'busybox-binsh-1\.37\.0-r34 '/);
  assert.match(dockerfile, /apk list -I \| grep -F 'ssl_client-1\.37\.0-r34 '/);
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
