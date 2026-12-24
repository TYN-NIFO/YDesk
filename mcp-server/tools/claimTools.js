import { z } from 'zod';

// "Coinnovation" is the old name of "Client Space Travel".
const businessUnitLabel = unit => (unit === 'Coinnovation' ? 'Client Space Travel' : unit);

const SCAN_PAGE_SIZE = 100;
const SCAN_MAX_PAGES = 50;

// Walks /api/claims (already scoped to what the caller may see) page by page and
// returns the claims that match, stopping once `wanted` are found.
async function scanClaims(apiClient, { query = {}, match, wanted = Infinity }) {
  const found = [];
  for (let page = 1; page <= SCAN_MAX_PAGES; page++) {
    const params = new URLSearchParams({ ...query, page: String(page), limit: String(SCAN_PAGE_SIZE) });
    const res = await apiClient.request(`/api/claims?${params}`);
    const claims = res.claims || (Array.isArray(res) ? res : []);
    for (const claim of claims) {
      if (match(claim)) found.push(claim);
      if (found.length >= wanted) return found;
    }
    if (claims.length < SCAN_PAGE_SIZE) break;
  }
  return found;
}

// Helper to resolve either a 24-hex Mongo _id or a human sequence claimId (e.g. claim_2026_00147).
// A reference the caller cannot see is reported the same way as one that does not exist.
async function resolveClaimMongoId(apiClient, idOrSeq) {
  if (/^[0-9a-fA-F]{24}$/.test(idOrSeq)) {
    return idOrSeq;
  }
  const [found] = await scanClaims(apiClient, { match: c => c.claimId === idOrSeq, wanted: 1 });
  if (!found) throw new Error(`Claim not found: no claim with reference ${idOrSeq}`);
  return found._id;
}

const idOf = value => (value && typeof value === 'object' ? value._id : value);

export function registerClaimTools(server, apiClient) {
  // 1. Submit a new expense claim
  server.tool(
    'submit_claim',
    'Submit a new expense claim with line items and optional receipt files. Validates against active company policy.',
    {
      businessUnit: z.enum(['Client Space Travel', 'Coinnovation', 'General']).default('General').describe('Business unit (e.g. General, Client Space Travel; Coinnovation is the old name)'),
      category: z.string().describe('Expense category (e.g., "Travel & Lodging", "Office & Admin", "Client Entertainment & Business Meals")'),
      lineItems: z.array(z.object({
        date: z.string().describe('Date of expense in YYYY-MM-DD format'),
        subCategory: z.string().describe('Sub-category. Use the exact sub-category names that get_company_policy lists for the category'),
        description: z.string().describe('Detailed description or business purpose of the expense'),
        amount: z.number().positive().describe('Expense amount'),
        currency: z.enum(['INR', 'USD', 'EUR']).default('INR').describe('Currency (defaults to INR)'),
        gstTotal: z.number().min(0).default(0).describe('GST or tax amount if applicable')
      })).min(1).describe('List of expense line items'),
      filePaths: z.array(z.string()).optional().describe('Optional list of absolute paths to receipt files on disk (PDF, JPG, PNG). These are attached to the first line item; use receipts to choose the line.'),
      receipts: z.array(z.object({
        path: z.string().describe('Absolute path to the receipt file on disk (PDF, JPG, PNG)'),
        lineItemIndex: z.number().int().min(0).default(0).describe('Which line item (0-based) this receipt belongs to'),
        label: z.string().default('supporting_doc').describe('Required policy document label, such as airline_invoice (see get_company_policy)')
      })).optional().describe('Optional receipt files, each attached to a chosen line item')
    },
    async ({ businessUnit = 'General', category, lineItems, filePaths = [], receipts = [] }) => {
      try {
        if (!apiClient.isAuthenticated) {
          return {
            content: [{
              type: 'text',
              text: '⚠️ You must log in first before submitting a claim. Use the "login" tool.'
            }],
            isError: true
          };
        }

        const formattedLineItems = lineItems.map(item => ({
          ...item,
          amountInINR: item.amountInINR || item.amount,
          gstTotal: item.gstTotal || 0,
          currency: item.currency || 'INR'
        }));

        const claimData = {
          businessUnit,
          category,
          lineItems: formattedLineItems
        };

        const result = await apiClient.submitClaim({ claimData, files: [...filePaths.map(filePath => ({ path: filePath })), ...receipts] });
        const claim = result.claim || result;

        const totalAmt = claim.grandTotal || claim.amount || formattedLineItems.reduce((acc, i) => acc + i.amount, 0);
        const displayId = claim.claimId || claim._id;
        const mongoId = claim._id;
        const attachedCount = Array.isArray(claim.lineItems)
          ? claim.lineItems.reduce((sum, item) => sum + (item.attachments?.length || 0), 0)
          : filePaths.length + receipts.length;

        return {
          content: [{
            type: 'text',
            text: [
              `🎉 Claim submitted successfully!`,
              `-----------------------------------------`,
              `Claim Reference: ${displayId}`,
              `Database ID: ${mongoId}`,
              `Category: ${claim.category}`,
              `Business Unit: ${businessUnitLabel(claim.businessUnit)}`,
              `Status: ${(claim.status || 'submitted').toUpperCase()}`,
              `Grand Total: ₹${totalAmt.toLocaleString()}`,
              `Line Items Count: ${formattedLineItems.length}`,
              `Attachments: ${attachedCount} file(s) attached`
            ].join('\n')
          }]
        };
      } catch (error) {
        return {
          content: [{
            type: 'text',
            text: `❌ Failed to submit claim: ${error.message}`
          }],
          isError: true
        };
      }
    }
  );

  // 2. List own claims
  server.tool(
    'list_my_claims',
    'List claims submitted by the current user. Supports filtering by status and category.',
    {
      status: z.enum(['submitted', 'approved', 'finance_approved', 'paid', 'rejected']).optional().describe('Filter by status'),
      category: z.string().optional().describe('Filter by category'),
      page: z.number().int().min(1).default(1).describe('Page number (default: 1)'),
      limit: z.number().int().min(1).max(100).default(10).describe('Items per page (default: 10)')
    },
    async ({ status, category, page = 1, limit = 10 }) => {
      try {
        if (!apiClient.isAuthenticated) {
          return {
            content: [{
              type: 'text',
              text: '⚠️ You must log in first. Use the "login" tool.'
            }],
            isError: true
          };
        }

        const query = new URLSearchParams();
        if (status) query.set('status', status);
        if (category) query.set('category', category);
        query.set('page', String(page));
        query.set('limit', String(limit));

        let claims;
        if (apiClient.hasRole('employee')) {
          const res = await apiClient.request(`/api/claims?${query.toString()}`);
          claims = res.claims || (Array.isArray(res) ? res : []);
        } else {
          // For other roles /api/claims also returns other people's claims, so keep only the caller's.
          if (!apiClient.user) await apiClient.getProfile();
          const me = String(apiClient.user._id || apiClient.user.id);
          const filters = {};
          if (status) filters.status = status;
          if (category) filters.category = category;
          const own = await scanClaims(apiClient, { query: filters, match: c => String(idOf(c.employeeId)) === me, wanted: page * limit });
          claims = own.slice((page - 1) * limit, page * limit);
        }

        if (claims.length === 0) {
          return {
            content: [{
              type: 'text',
              text: 'No claims found matching your criteria.'
            }]
          };
        }

        const formatted = claims.map((c, index) => {
          const id = c.claimId || c._id;
          const amt = c.grandTotal || c.amount || 0;
          const date = c.createdAt ? new Date(c.createdAt).toLocaleDateString() : 'N/A';
          return `${index + 1}. [${(c.status || 'SUBMITTED').toUpperCase()}] ID: ${id} (DB ID: ${c._id}) | ₹${amt.toLocaleString()} | Category: ${c.category} | Date: ${date} | BU: ${businessUnitLabel(c.businessUnit)}`;
        }).join('\n');

        return {
          content: [{
            type: 'text',
            text: `Found ${claims.length} claim(s):\n\n${formatted}`
          }]
        };
      } catch (error) {
        return {
          content: [{
            type: 'text',
            text: `Failed to list claims: ${error.message}`
          }],
          isError: true
        };
      }
    }
  );

  // 3. Get claim details
  server.tool(
    'get_claim_details',
    'Get full breakdown of a claim by its ID or sequence number, including line items, attachments, approval status, and settlement details.',
    {
      claimId: z.string().describe('The Mongo ObjectId or unique claim ID sequence (e.g. claim_2026_00147)')
    },
    async ({ claimId }) => {
      try {
        if (!apiClient.isAuthenticated) {
          return {
            content: [{
              type: 'text',
              text: '⚠️ Please log in first.'
            }],
            isError: true
          };
        }

        const resolvedId = await resolveClaimMongoId(apiClient, claimId);
        const res = await apiClient.request(`/api/claims/${resolvedId}`);
        const claim = res.claim || res;

        const lines = [
          `📄 Claim Details: ${claim.claimId || claim._id}`,
          `=========================================`,
          `Database ID: ${claim._id}`,
          `Status: ${(claim.status || 'SUBMITTED').toUpperCase()}`,
          `Employee: ${claim.employeeId?.name || 'N/A'} (${claim.employeeId?.email || 'N/A'})`,
          `Business Unit: ${businessUnitLabel(claim.businessUnit)}`,
          `Category: ${claim.category}`,
          `Grand Total: ₹${(claim.grandTotal || claim.amount || 0).toLocaleString()}`,
          `Net Payable: ₹${(claim.netPayable || claim.grandTotal || 0).toLocaleString()}`,
          `Created At: ${claim.createdAt ? new Date(claim.createdAt).toLocaleString() : 'N/A'}`,
          ``,
          `Line Items (${(claim.lineItems || []).length}):`
        ];

        (claim.lineItems || []).forEach((item, i) => {
          const itemDate = item.date ? new Date(item.date).toLocaleDateString() : 'N/A';
          lines.push(`  ${i + 1}. [${itemDate}] ${item.subCategory}: ${item.description}`);
          lines.push(`     Amount: ₹${item.amountInINR || item.amount} (GST: ₹${item.gstTotal || 0})`);
          if (item.attachments && item.attachments.length > 0) {
            lines.push(`     Receipt Attachments (${item.attachments.length}):`);
            item.attachments.forEach(att => {
              lines.push(`       📎 ${att.name || 'Receipt'} (Key: ${att.storageKey || 'N/A'})`);
              if (att.url) lines.push(`          URL: ${att.url}`);
            });
          }
        });

        lines.push('');
        lines.push('Approval & Settlement Status:');
        lines.push(`- Finance Approval: ${claim.financeApproval?.status || 'Pending'}`);
        if (claim.financeApproval?.approvedBy) {
          lines.push(`  ↳ Approved by: ${claim.financeApproval.approvedBy.name || claim.financeApproval.approvedBy} at ${claim.financeApproval.approvedAt}`);
        }
        if (claim.payment?.paidBy) {
          lines.push(`- Payment: PAID via ${claim.payment.channel} on ${new Date(claim.payment.paidAt).toLocaleDateString()}`);
        } else {
          lines.push(`- Payment: Unpaid`);
        }

        return {
          content: [{
            type: 'text',
            text: lines.join('\n')
          }]
        };
      } catch (error) {
        return {
          content: [{
            type: 'text',
            text: `Failed to fetch claim details: ${error.message}`
          }],
          isError: true
        };
      }
    }
  );

  // 4. Finance Review Claim (approve / reject)
  server.tool(
    'finance_review_claim',
    'Review a claim as finance manager. Approves for payment or rejects. (Restricted to finance_manager and admin roles).',
    {
      claimId: z.string().describe('Claim ID or reference to approve or reject'),
      action: z.enum(['approve', 'reject']).describe('Action: "approve" or "reject"'),
      reason: z.string().optional().describe('Reason for rejection (required if rejecting)'),
      notes: z.string().optional().describe('Optional notes for audit records')
    },
    async ({ claimId, action, reason, notes }) => {
      try {
        if (!apiClient.isAuthenticated) {
          return {
            content: [{ type: 'text', text: '⚠️ Please log in first.' }],
            isError: true
          };
        }

        if (!apiClient.hasRole('finance_manager', 'admin')) {
          return {
            content: [{
              type: 'text',
              text: `⛔ Access Denied: Your role is '${apiClient.currentRole}'. Only finance managers or admins can perform finance approvals.`
            }],
            isError: true
          };
        }

        if (action === 'reject' && !reason) {
          return {
            content: [{
              type: 'text',
              text: '⚠️ A reason must be provided when rejecting a claim.'
            }],
            isError: true
          };
        }

        const resolvedId = await resolveClaimMongoId(apiClient, claimId);
        const res = await apiClient.request(`/api/claims/${resolvedId}/finance-approve`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action, notes, reason })
        });

        return {
          content: [{
            type: 'text',
            text: `✅ Claim ${claimId} finance review processed: ${action.toUpperCase()}.\nStatus: ${res.claim?.status || res.status || 'Updated'}`
          }]
        };
      } catch (error) {
        return {
          content: [{
            type: 'text',
            text: `Finance review failed: ${error.message}`
          }],
          isError: true
        };
      }
    }
  );

  // 5. Settle Claim Payment
  server.tool(
    'settle_claim_payment',
    'Mark a finance-approved claim as settled and paid. (Restricted to finance_manager and admin roles).',
    {
      claimId: z.string().describe('Claim ID or reference to mark as paid'),
      channel: z.enum(['Bank Transfer', 'Cash', 'Check']).default('Bank Transfer').describe('Payout channel')
    },
    async ({ claimId, channel = 'Bank Transfer' }) => {
      try {
        if (!apiClient.isAuthenticated) {
          return {
            content: [{ type: 'text', text: '⚠️ Please log in first.' }],
            isError: true
          };
        }

        if (!apiClient.hasRole('finance_manager', 'admin')) {
          return {
            content: [{
              type: 'text',
              text: `⛔ Access Denied: Your role is '${apiClient.currentRole}'. Only finance managers and admins can mark claims as paid.`
            }],
            isError: true
          };
        }

        const resolvedId = await resolveClaimMongoId(apiClient, claimId);
        const res = await apiClient.request(`/api/claims/${resolvedId}/mark-paid`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ channel })
        });

        return {
          content: [{
            type: 'text',
            text: `💰 Claim ${claimId} successfully settled and marked as PAID!\nChannel: ${channel}\nPaid At: ${new Date().toLocaleString()}`
          }]
        };
      } catch (error) {
        return {
          content: [{
            type: 'text',
            text: `Settlement failed: ${error.message}`
          }],
          isError: true
        };
      }
    }
  );

  // 6. List All Claims (Company-wide for Finance & Admin)
  server.tool(
    'list_all_claims',
    'View all claims across the company with filtering options. (Restricted to finance_manager and admin roles).',
    {
      status: z.enum(['submitted', 'approved', 'finance_approved', 'paid', 'rejected']).optional().describe('Filter by status'),
      category: z.string().optional().describe('Filter by category'),
      page: z.number().int().min(1).default(1).describe('Page number'),
      limit: z.number().int().min(1).max(100).default(20).describe('Limit per page')
    },
    async ({ status, category, page = 1, limit = 20 }) => {
      try {
        if (!apiClient.isAuthenticated) {
          return {
            content: [{ type: 'text', text: '⚠️ Please log in first.' }],
            isError: true
          };
        }

        if (!apiClient.hasRole('finance_manager', 'admin', 'executive')) {
          return {
            content: [{
              type: 'text',
              text: `⛔ Access Denied: Viewing all company claims requires finance_manager or admin role.`
            }],
            isError: true
          };
        }

        const query = new URLSearchParams();
        if (status) query.set('status', status);
        if (category) query.set('category', category);
        query.set('page', String(page));
        query.set('limit', String(limit));

        const res = await apiClient.request(`/api/claims?${query.toString()}`);
        const claims = res.claims || (Array.isArray(res) ? res : []);

        if (claims.length === 0) {
          return {
            content: [{
              type: 'text',
              text: 'No claims found matching the filter.'
            }]
          };
        }

        const formatted = claims.map((c, index) => {
          const id = c.claimId || c._id;
          const employee = c.employeeId?.name || 'Unknown';
          const amt = c.grandTotal || c.amount || 0;
          return `${index + 1}. [${(c.status || 'SUBMITTED').toUpperCase()}] ID: ${id} (DB ID: ${c._id}) | Employee: ${employee} | ₹${amt.toLocaleString()} | Category: ${c.category} | BU: ${businessUnitLabel(c.businessUnit)}`;
        }).join('\n');

        return {
          content: [{
            type: 'text',
            text: `📋 Company Claims (${claims.length} retrieved):\n\n${formatted}`
          }]
        };
      } catch (error) {
        return {
          content: [{
            type: 'text',
            text: `Failed to retrieve claims: ${error.message}`
          }],
          isError: true
        };
      }
    }
  );

  // 7. Claim Analytics and Summary
  server.tool(
    'get_claim_stats',
    'Get overall claim statistics, breakdown by status, total counts, and aggregate claim amounts. (Restricted to finance_manager and admin).',
    {},
    async () => {
      try {
        if (!apiClient.isAuthenticated) {
          return {
            content: [{ type: 'text', text: '⚠️ Please log in first.' }],
            isError: true
          };
        }

        const res = await apiClient.request('/api/claims/stats');

        const breakdown = (res.statusStats || []).map(s => {
          return `  • ${(s._id || 'UNKNOWN').toUpperCase()}: ${s.count} claim(s)`;
        }).join('\n');

        const text = [
          `📊 Claim Settlement Analytics`,
          `---------------------------------`,
          `Total Claims: ${res.totalClaims || 0}`,
          `Total Claimed Amount: ₹${(res.totalAmount || 0).toLocaleString()}`,
          ``,
          `Status Breakdown:`,
          breakdown || '  No data available'
        ].join('\n');

        return {
          content: [{
            type: 'text',
            text
          }]
        };
      } catch (error) {
        return {
          content: [{
            type: 'text',
            text: `Failed to fetch claim stats: ${error.message}`
          }],
          isError: true
        };
      }
    }
  );
}
