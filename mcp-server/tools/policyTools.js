import { z } from 'zod';

// When the policy defines sub-categories, claims must use those exact names.
function categoryLines(policy) {
  if (!policy.categoryDefinitions?.length) {
    return ['Allowed Expense Categories:', ...(policy.claimCategories || []).map(cat => `  • ${cat}`)];
  }
  return [
    'Allowed Expense Categories (use these exact sub-category names on each line item):',
    ...policy.categoryDefinitions.filter(cat => cat.active !== false).flatMap(cat => [
      `  • ${cat.name}`,
      ...(cat.subCategories || []).map(sub => `      - ${sub.name}`)
    ])
  ];
}

function documentLines(policy) {
  const entries = Object.entries(policy.requiredDocuments || {}).filter(([, labels]) => Array.isArray(labels) && labels.length);
  if (!entries.length) return [];
  return [
    '',
    'Required receipt labels per line type (flight, train, lodging and meal come from the sub-category name; other lines use default):',
    ...entries.map(([type, labels]) => `  • ${type}: ${labels.join(', ')}`)
  ];
}

export function registerPolicyTools(server, apiClient) {
  // Get active expense policy
  server.tool(
    'get_company_policy',
    'Retrieve the active company expense policy, including allowed categories and sub-categories, required receipt labels, the approval flow, and payout channels.',
    {},
    async () => {
      try {
        const response = await apiClient.request('/api/policy/current');
        const policy = response.policy || response;

        const summary = [
          `📋 Company Expense Policy (Version: ${policy.version || 'v1.0'})`,
          `-------------------------------------------------------`,
          `Approval Flow: Finance approves or rejects each submitted claim, then finance records the payment.`,
          `Mileage Rate: ₹${policy.mileageRate || 12}/km`,
          `Allowed Receipt File Types: ${(policy.allowedFileTypes || ['pdf', 'jpg', 'png']).join(', ')} (Max size: ${policy.maxFileSizeMB || 10}MB)`,
          `Payout Channels: ${(policy.payoutChannels || ['Bank Transfer', 'Cash', 'Check']).join(', ')}`,
          ``,
          ...categoryLines(policy),
          ...documentLines(policy)
        ].join('\n');

        return {
          content: [{
            type: 'text',
            text: summary
          }]
        };
      } catch (error) {
        return {
          content: [{
            type: 'text',
            text: `Failed to fetch policy: ${error.message}`
          }],
          isError: true
        };
      }
    }
  );
}
