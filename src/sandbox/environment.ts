import type { PortRange } from "./ports.ts";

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
  "PATH",
  "SHELL",
  "SSL_CERT_DIR",
  "SSL_CERT_FILE",
  "TERM",
  "TZ",
  "USER",
  "https_proxy",
  "http_proxy",
];

const BOARD_HOST = "127.0.0.1";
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

function reachBoardDirectly(): Record<string, string> {
  const { NO_PROXY: upper, no_proxy: lower } = process.env;
  const addBoard = (exceptions: string | undefined): string =>
    exceptions ? `${exceptions},${BOARD_HOST}` : BOARD_HOST;
  return { NO_PROXY: addBoard(upper || lower), no_proxy: addBoard(lower || upper) };
}

function describePorts(ports: PortRange | null): Record<string, string> {
  return ports === null
    ? {}
    : { PORT: String(ports.first), SWARM_PORT_RANGE: `${ports.first}-${ports.last}` };
}

export function createAgentEnvironment(
  temporaryDirectory: string,
  subscriptionToken: string | undefined,
  ports: PortRange | null,
): Record<string, string> {
  return {
    ...pick(INHERITED_VARIABLES),
    ...reachBoardDirectly(),
    ...describePorts(ports),
    ...(subscriptionToken === undefined
      ? pick(CREDENTIAL_VARIABLES)
      : { [TOKEN_VARIABLE]: subscriptionToken }),
    DISABLE_AUTOUPDATER: "1",
    TMPDIR: temporaryDirectory,
    CLAUDE_CODE_TMPDIR: temporaryDirectory,
  };
}
