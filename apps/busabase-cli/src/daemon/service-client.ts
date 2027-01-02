import {
  COMPUTER_SERVICE_PATHS,
  type ComputerCheckIn,
  ComputerCheckInSchema,
  type ComputerReport,
  type RegisterComputerInput,
  type RegisteredComputer,
  RegisteredComputerSchema,
} from "busabase-contract/domains/agents/computer-service";

/** The requests a connected computer makes to its server. */

const REQUEST_TIMEOUT_MS = 20_000;

/** The server answered, and said no. `message` is meant for the person. */
export class ServiceRefusal extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** The server could not be asked at all. */
export class ServiceUnreachable extends Error {}

async function post(server: string, path: string, token: string, body: unknown): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(`${server}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    throw new ServiceUnreachable(`Could not reach ${server}.`, { cause: error });
  }
  const answer = (await response.json().catch(() => null)) as { message?: unknown } | null;
  if (response.ok && answer) return answer;
  if (response.status < 500 && typeof answer?.message === "string")
    throw new ServiceRefusal(response.status, answer.message);
  // A Busabase without these addresses answers with a page, or its own "not found".
  if (response.ok || response.status === 404)
    throw new ServiceRefusal(404, `${server} cannot use agents on your own computers yet.`);
  // Anything else is not our answer: a proxy, or a sign-in page of the network it is on.
  throw new ServiceUnreachable(`${server} answered with HTTP ${response.status}.`);
}

export const registerComputer = async (
  server: string,
  token: string,
  input: RegisterComputerInput,
): Promise<RegisteredComputer> =>
  RegisteredComputerSchema.parse(await post(server, COMPUTER_SERVICE_PATHS.register, token, input));

/** Asked before anyone signs in. Throws the server's reason when it cannot take a computer. */
export async function requireComputerSupport(server: string): Promise<void> {
  try {
    await post(server, COMPUTER_SERVICE_PATHS.register, "none", {});
  } catch (error) {
    if (!(error instanceof ServiceRefusal && error.status === 401)) throw error;
  }
}

export const checkIn = async (
  server: string,
  credential: string,
  report: ComputerReport,
): Promise<ComputerCheckIn> =>
  ComputerCheckInSchema.parse(
    await post(server, COMPUTER_SERVICE_PATHS.checkIn, credential, report),
  );

export const disconnectComputer = (server: string, credential: string): Promise<unknown> =>
  post(server, COMPUTER_SERVICE_PATHS.disconnect, credential, {});

export const bridgeUrl = (server: string): string =>
  `${server.replace(/^http/, "ws")}${COMPUTER_SERVICE_PATHS.bridge}`;
