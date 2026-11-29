// Types for the Cloudflare Worker module so the tests can import it.
declare const worker: {
  fetch(request: Request, env: Record<string, string | undefined>): Promise<Response>;
};
export default worker;
