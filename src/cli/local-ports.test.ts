import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { isAlive, Operator, waitFor } from "../../test/operator.ts";
import { createSoul } from "../../test/souls.ts";
import { agentSettingsSchema } from "../contract/index.ts";

const SOUL = createSoul("You are server-1. You run the server.");
const SERVER = { turns: [[{ do: "serve" as const }]] };

async function openLead(operator: Operator) {
  await operator.run("start", "hello", "--spec", operator.writeSpec("1. Hello."));
  await operator.waitForState("hello", "idle");
  return operator.openBoardAs("hello", "lead");
}

function readNetwork(operator: Operator, agent: string) {
  const path = join(operator.teamsDir, "hello/state/agents", agent, "settings.json");
  return agentSettingsSchema.parse(JSON.parse(readFileSync(path, "utf8"))).sandbox.network;
}

const portsOf = async (operator: Operator, agent: string) =>
  (await waitFor(agent, async () => operator.startsOf(agent).at(-1))).ports;

const serverOf = (operator: Operator, index = 0) =>
  waitFor("the server", async () => operator.toolProcesses()[index]);

const canConnect = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = connect({ port, host: "127.0.0.1" });
    socket.on("connect", () => resolve(true)).on("error", () => resolve(false));
    socket.on("connect", () => socket.destroy());
  });

describe("local-ports", () => {
  it("opens local ports only for the agents that have it, each with its own range", async () => {
    await using operator = new Operator();
    await using other = new Operator();
    await using lead = await openLead(operator);
    await using _ = await openLead(other);
    await lead.call("spawn", { name: "server-1", soul: SOUL, tools: ["local-ports"] });
    await lead.call("spawn", { name: "server-2", soul: SOUL, tools: ["local-ports"] });
    await lead.call("spawn", { name: "plain", soul: SOUL });

    const ranges = await Promise.all(
      ["server-1", "server-2"].map(async (agent) => {
        const { first, range } = await portsOf(operator, agent);
        expect(range).toBe(`${first}-${Number(first) + 19}`);
        expect(readNetwork(operator, agent).allowLocalBinding).toBe(true);
        return Number(first);
      }),
    );

    expect(Math.abs((ranges[0] ?? 0) - (ranges[1] ?? 0))).toBeGreaterThanOrEqual(20);
    for (const agent of ["lead", "plain"]) {
      expect(await portsOf(operator, agent)).toEqual({});
      expect(readNetwork(operator, agent)).not.toHaveProperty("allowLocalBinding");
    }
    const { agents } = await operator.status("hello");
    expect(agents[1]?.tools).toEqual(["board", "local-ports"]);
  });

  it("ends the servers of an agent that leaves, and of all when the team ends", async () => {
    await using operator = new Operator({ peers: { "server-1": SERVER, "server-2": SERVER } });
    await using lead = await openLead(operator);
    await lead.call("spawn", { name: "server-1", soul: SOUL, tools: ["local-ports"] });
    const first = await serverOf(operator);
    await lead.call("spawn", { name: "server-2", soul: SOUL, tools: ["local-ports"] });
    const second = await serverOf(operator, 1);
    const port = Number((await portsOf(operator, "server-1")).first);
    expect(await canConnect(port)).toBe(true);

    await lead.call("retire", { name: "server-1", reason: "not needed" });

    expect(isAlive(first)).toBe(false);
    expect(await canConnect(port)).toBe(false);
    expect(isAlive(second)).toBe(true);
    await operator.run("stop", "hello", "--now");
    expect(isAlive(second)).toBe(false);
  });

  it("leaves alone a program of the operator that listens on a port of the range", async () => {
    await using operator = new Operator();
    await using lead = await openLead(operator);
    await lead.call("spawn", { name: "server-1", soul: SOUL, tools: ["local-ports"] });
    const port = Number((await portsOf(operator, "server-1")).first) + 5;
    const program = spawn(
      process.execPath,
      ["-e", `require("node:net").createServer().listen(${port}, "127.0.0.1")`],
      { cwd: operator.root, stdio: "ignore" },
    );
    await waitFor("the program", async () => ((await canConnect(port)) ? true : undefined));

    await lead.call("retire", { name: "server-1", reason: "not needed" });

    expect(await canConnect(port)).toBe(true);
    program.kill();
  });

  it("ends the server that a crashed agent started just before, and keeps the range", async () => {
    await using operator = new Operator({
      peers: { "server-1": { turns: [[{ do: "serve" }, { do: "exit", code: 9 }]] } },
    });
    await using lead = await openLead(operator);

    await lead.call("spawn", { name: "server-1", soul: SOUL, tools: ["local-ports"] });

    await waitFor("the restart", async () => operator.startsOf("server-1")[1]);
    expect(isAlive(await serverOf(operator))).toBe(false);
    const [before, after] = operator.startsOf("server-1").map(({ ports }) => ports);
    expect(after).toEqual(before);
  });

  it("ends the servers that a killed supervisor left behind, on resume", async () => {
    await using operator = new Operator({ peers: { "server-1": SERVER } });
    await using lead = await openLead(operator);
    await lead.call("spawn", { name: "server-1", soul: SOUL, tools: ["local-ports"] });
    const server = await serverOf(operator);
    await operator.killSupervisor("hello");
    for (const { pid } of operator.starts()) {
      await waitFor("the agents to end", async () => (isAlive(pid) ? undefined : true));
    }
    expect(isAlive(server)).toBe(true);

    await operator.run("resume", "hello");

    await waitFor("the restart", async () => operator.startsOf("server-1")[1]);
    expect(isAlive(server)).toBe(false);
    const [before, after] = operator.startsOf("server-1").map(({ ports }) => ports);
    expect(after).toEqual(before);
  });
});
