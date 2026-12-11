import { pathToFileURL } from 'node:url';

const APPROVED_ROOT = 'c45ae40c8f054abd35c8698f838056be9122663d';
const APPROVED_FRONTEND = '4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e';

export const SOURCE_PROFILES = Object.freeze({
  'approved-release': Object.freeze({
    name: 'approved-release',
    rootCommit: APPROVED_ROOT,
    frontendGitlink: APPROVED_FRONTEND,
    requiredRootAncestors: Object.freeze([
      '18b574e454f6d48e4eb7c79656a87d822bef3c5b',
      'eee4fa18f3a84d554aadea5ac0b2073f0dd51efb',
    ]),
    requiredFrontendAncestors: Object.freeze([APPROVED_FRONTEND]),
    archiveSuffix: '',
    artifactDestination: 'local-oci-archive',
    publisherEligibleSource: true,
  }),
  'final-source-scan-only': Object.freeze({
    name: 'final-source-scan-only',
    rootCommit: '6515a054661325da7ae2f82be5973229e8fd33ed',
    frontendGitlink: '97a00403fc2c95ca560731fa1bd8038b704ca391',
    requiredRootAncestors: Object.freeze([
      APPROVED_ROOT,
      '18b574e454f6d48e4eb7c79656a87d822bef3c5b',
      'eee4fa18f3a84d554aadea5ac0b2073f0dd51efb',
      '4443d68e78064dcb03af64f622bb8503bcd8c52b',
      '2889c62614f9456ef7f3d9cc8420f104ec2ad665',
    ]),
    requiredFrontendAncestors: Object.freeze([APPROVED_FRONTEND]),
    archiveSuffix: '-6515a054',
    artifactDestination: 'local-oci-archive',
    publisherEligibleSource: false,
  }),
});

export function resolveSourceProfile(name) {
  const profile = SOURCE_PROFILES[name];
  if (!profile) throw new Error('unknown fixed KYC source profile');
  return profile;
}

function main(args) {
  if (args.length !== 1) {
    process.stderr.write('A fixed KYC source profile name is required.\n');
    return 2;
  }
  try {
    process.stdout.write(`${JSON.stringify(resolveSourceProfile(args[0]))}\n`);
    return 0;
  } catch {
    process.stderr.write('Unknown fixed KYC source profile.\n');
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
