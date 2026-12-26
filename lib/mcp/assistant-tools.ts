import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { executeTool, TOOLS, toolFingerprint } from '@/lib/ai-tools'
import { registerLogged, type ToolContext } from '@/lib/mcp/tools'
import type { ToolKind } from '@/lib/mcp/log'

// The wider CRM, exposed by reusing the executor the Tui assistant and the
// dashboard's one-tap email actions already run (lib/ai-tools.ts), so these
// behave exactly as they do there. This is an ALLOW-LIST: a tool is reachable
// from Claude only if it is named here. Deliberately absent:
//   - every delete (jobs, documents, clients, Xero invoices) and Xero void /
//     payment removal; crm_write's own `delete` action is refused below
//   - Xero repeating invoices (they bill clients every month by themselves)
//   - the assistant's own memory, inbox reading, and chat-only tools
// Anything that emails a client is registered under a *_sends_to_client name.

const READ = [
  'list_todos', 'list_documents', 'get_document', 'get_proposal', 'list_deliverables', 'get_dashboard_stats',
  'list_subscriptions', 'get_content_backlog', 'get_your_week', 'work_out_travel',
  'list_xero_contacts', 'list_xero_invoices', 'get_xero_invoice_detail', 'list_xero_repeating_invoices', 'crm_read',
]
const WRITE = [
  'create_todo', 'complete_todo', 'create_document', 'prepare_contract', 'create_contract', 'update_contract',
  'prepare_proposal', 'create_proposal', 'update_proposal', 'create_deliverable', 'add_subscription', 'update_subscription',
  'toggle_task', 'log_shoot', 'confirm_shoot', 'waive_retainer_month', 'unwaive_retainer_month',
  'create_xero_invoice', 'approve_xero_invoice', 'crm_write',
]
// The assistant's confirm-before-send button does not exist in a connector, so
// the send is two-step: preview first, then the same call with confirmed:true.
const SENDS_TO_CLIENT: Record<string, string> = { send_xero_invoice: 'send_xero_invoice_sends_to_client' }

export const ASSISTANT_TOOL_NAMES = [...READ, ...WRITE, ...Object.values(SENDS_TO_CLIENT)]

export function registerAssistantTools(server: McpServer, ctx: ToolContext) {
  const defs = new Map(TOOLS.map((t) => [t.name, t]))
  const add = (internal: string, mcpName: string, kind: ToolKind) => {
    const def = defs.get(internal)
    if (!def) { console.error('[mcp] assistant tool missing, skipped:', internal); return }
    const sends = kind === 'client'
    registerLogged(server, ctx, {
      name: mcpName,
      kind,
      title: mcpName.replace(/_/g, ' '),
      description: `${sends ? 'SENDS TO CLIENT: emails the client. Only call when the owner has explicitly asked for this. ' : ''}${def.description ?? ''}`,
      inputSchema: sends
        ? z.object({ ...(z.fromJSONSchema(def.input_schema as never) as z.ZodObject<z.ZodRawShape>).shape, confirmed: z.boolean().optional().describe('Leave out on the first call: you get a preview of what will be emailed. Set true only after the owner has seen the preview and said to send it.') })
        : z.fromJSONSchema(def.input_schema as never) as z.ZodType,
      annotations: { readOnlyHint: kind === 'read', destructiveHint: false, idempotentHint: kind === 'read', openWorldHint: sends },
      run: async (args, c) => {
        if (internal === 'crm_write' && args.action === 'delete') return { error: 'Deleting is not available through this connector.' }
        // Client-facing tools are two-step: without confirmed:true the CRM's own
        // confirmation gate answers with a preview and nothing is sent.
        const { confirmed, ...rest } = args
        const raw = await executeTool(internal, rest, c.admin, sends && confirmed === true ? { approvals: [toolFingerprint(internal, rest)] } : {})
        try { return JSON.parse(raw) } catch { return { result: raw } }
      },
    })
  }
  for (const n of READ) add(n, n, 'read')
  for (const n of WRITE) add(n, n, 'write')
  for (const [internal, mcp] of Object.entries(SENDS_TO_CLIENT)) add(internal, mcp, 'client')
}
