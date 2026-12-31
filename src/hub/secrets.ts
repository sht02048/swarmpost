const SECRETS: [kind: string, pattern: RegExp][] = [
  ["a private key", /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g],
  ["a GitHub token", /(?:gh[oprsu]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})/g],
  ["an Anthropic key", /sk-ant-[A-Za-z0-9_-]{20,}/g],
  ["an AWS access key", /(?<![A-Z0-9])(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Z0-9])/g],
  ["an npm token", /npm_[A-Za-z0-9]{36}\b/g],
  ["a Slack token", /xox[abeprs]-[A-Za-z0-9-]{20,}/g],
  ["a Google API key", /AIza[A-Za-z0-9_-]{35}/g],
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

export function hideKnownSecrets(text: string): string {
  return SECRETS.reduce((hidden, [, pattern]) => hidden.replaceAll(pattern, "[secret]"), text);
}
