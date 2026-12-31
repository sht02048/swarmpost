const SECRETS: [kind: string, pattern: RegExp][] = [
  ["a private key", /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g],
  ["a GitHub token", /\b(?:gh[oprsu]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})/g],
  ["an Anthropic key", /\bsk-ant-[A-Za-z0-9_-]{20,}/g],
  ["an AWS access key", /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g],
  ["an npm token", /\bnpm_[A-Za-z0-9]{36}\b/g],
  ["a Slack token", /\bxox[abeprs]-[A-Za-z0-9-]{20,}/g],
  ["a Google API key", /\bAIza[A-Za-z0-9_-]{35}/g],
];

export interface FoundSecret {
  kind: string;
  index: number;
}

export function findSecrets(text: string, isKnown: (secret: string) => boolean): FoundSecret[] {
  return SECRETS.flatMap(([kind, pattern]) =>
    [...text.matchAll(pattern)]
      .filter(([secret]) => !isKnown(secret))
      .map(({ index }) => ({ kind, index })),
  );
}
