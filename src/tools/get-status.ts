import { toolResponse } from '../response.js';
import { collectStatus } from '../status.js';
import { versionReport } from '../runtime.js';
import type { Tool } from './types.js';

async function handler() {
  const [status, versions] = await Promise.all([collectStatus(), versionReport()]);
  return toolResponse({
    version: versions.version,
    runningVersions: versions.running.map(({ version, count }) => ({ version, sessions: count })),
    ...(versions.warning ? { versionWarning: versions.warning } : {}),
    accounts: status.accounts,
    security: status.security,
    activity: status.activity,
  });
}

export const getStatusTool: Tool = {
  definition: {
    name: 'get_status',
    description:
      'Return the same structured data the `mailman status` CLI command renders as a tree — the running version and every mailman version running on this machine (versionWarning when a session is out of date), accounts, security state, and recent activity counts.',
    inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  },
  handler,
};
