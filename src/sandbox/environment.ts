const INHERITED_VARIABLES = [
  "ANTHROPIC_BASE_URL",
  "CLAUDE_CONFIG_DIR",
  "HOME",
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "LOGNAME",
  "NODE_EXTRA_CA_CERTS",
  "NO_PROXY",
  "PATH",
  "SHELL",
  "SSL_CERT_DIR",
  "SSL_CERT_FILE",
  "TERM",
  "TZ",
  "USER",
  "https_proxy",
  "http_proxy",
  "no_proxy",
];

const LOGIN_VARIABLES = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"];
const TOKEN_VARIABLE = "CLAUDE_CODE_OAUTH_TOKEN";

export const CREDENTIAL_VARIABLES = [...LOGIN_VARIABLES, TOKEN_VARIABLE];

function pick(names: string[]): Record<string, string> {
  return Object.fromEntries(
    names.flatMap((name) => {
      const value = process.env[name];
      return value === undefined ? [] : [[name, value]];
    }),
  );
}

export function createAgentEnvironment(
  temporaryDirectory: string,
  subscriptionToken: string | undefined,
): Record<string, string> {
  return {
    ...pick(INHERITED_VARIABLES),
    ...(subscriptionToken === undefined
      ? pick(CREDENTIAL_VARIABLES)
      : { [TOKEN_VARIABLE]: subscriptionToken }),
    DISABLE_AUTOUPDATER: "1",
    TMPDIR: temporaryDirectory,
    CLAUDE_CODE_TMPDIR: temporaryDirectory,
  };
}
