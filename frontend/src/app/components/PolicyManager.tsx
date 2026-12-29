'use client';

import { useEffect, useState } from 'react';
import { useGetPolicyQuery, useUpdatePolicyMutation, useGetPolicyHistoryQuery } from '@/lib/api';
import { Save, RotateCcw, ShieldCheck, Plus } from 'lucide-react';
import toast from 'react-hot-toast';
import { PageHeading, FormSection, Field } from './ui/WorkspaceUI';
import { categoryMaster, Category } from '@/lib/categoryMaster';

const RATE_CURRENCIES = ['USD', 'EUR'] as const;

export default function PolicyManager() {
  const { data: currentPolicy, isLoading, error } = useGetPolicyQuery({});
  const { data: history, isLoading: historyLoading, isError: historyFailed } = useGetPolicyHistoryQuery({});
  const [savePolicy, { isLoading: saving }] = useUpdatePolicyMutation();
  const [draft, setDraft] = useState<any>(null);
  const [rates, setRates] = useState<Record<string, string>>({ USD: '', EUR: '' });
  const [newCategory, setNewCategory] = useState({ name: '', subCategories: '' });
  const resetDraft = (policy: any) => {
    setDraft(JSON.parse(JSON.stringify(policy)));
    setRates(Object.fromEntries(RATE_CURRENCIES.map(currency => [currency, policy.exchangeRates?.[currency] ? String(policy.exchangeRates[currency]) : ''])));
    setNewCategory({ name: '', subCategories: '' });
  };
  useEffect(() => { if (currentPolicy) resetDraft(currentPolicy); }, [currentPolicy]);
  if (isLoading) return <p role="status">Loading reimbursement policy…</p>;
  if (error || !draft) return <p role="alert">The policy could not be loaded. Refresh the page to retry.</p>;

  // Without its own definitions the policy uses the built-in categories, so start from those.
  const categories: Category[] = draft.categoryDefinitions?.length ? draft.categoryDefinitions : categoryMaster;
  const setCategories = (next: Category[]) => setDraft({ ...draft, categoryDefinitions: next });
  const toggleCategory = (index: number) => {
    const category = categories[index];
    const enabling = category.active === false;
    if (!enabling && categories.filter(entry => entry.active !== false).length === 1) { toast.error('Keep at least one category enabled'); return; }
    setCategories(categories.map((entry, position) => position === index ? { ...entry, active: enabling } : entry));
  };
  const addCategory = () => {
    const name = newCategory.name.trim();
    const subCategories = newCategory.subCategories.split(',').map(sub => sub.trim()).filter(Boolean);
    if (!name || !subCategories.length) { toast.error('Enter a category name and at least one subcategory'); return; }
    if (categories.some(category => category.name.toLowerCase() === name.toLowerCase())) { toast.error('A category with this name already exists'); return; }
    setCategories([...categories, { name, active: true, subCategories: subCategories.map(sub => ({ name: sub })) }]);
    setNewCategory({ name: '', subCategories: '' });
  };

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    const filled = RATE_CURRENCIES.filter(currency => rates[currency].trim());
    if (filled.length === 1) { toast.error('Set both the USD and EUR rates, or leave both empty to use live rates'); return; }
    const exchangeRates = Object.fromEntries(filled.map(currency => [currency, Number(rates[currency])]));
    if (Object.values(exchangeRates).some(rate => !(rate > 0))) { toast.error('Exchange rates must be greater than zero'); return; }
    try {
      const { _id, createdAt, updatedAt, __v, updatedBy, ...data } = draft;
      await savePolicy({ ...data, exchangeRates, version: new Date().toISOString(), maxFileSizeMB: Math.min(data.maxFileSizeMB || 4, 4) }).unwrap();
      toast.success('Policy saved');
    } catch (failure: any) { toast.error(failure.data?.details || failure.data?.error || 'Could not save the policy'); }
  };

  const versions: any[] = history?.policies || [];
  const usesPolicyRates = currentPolicy.exchangeRates?.USD > 0 && currentPolicy.exchangeRates?.EUR > 0;

  return <div>
    <PageHeading title="Reimbursement policy" description="Set the receipt requirements and rules for every expense." icon={ShieldCheck} />
    <form onSubmit={save} className="ui-form-layout">
      <div className="ui-form-main">
        <FormSection title="Travel" description="Mileage reimbursement.">
          <div className="max-w-xs"><Field label="Mileage rate (INR / km)" htmlFor="policy-mileage"><input id="policy-mileage" className="ui-control" type="number" min="0" step="0.01" required value={draft.mileageRate ?? 12} onChange={event => setDraft({ ...draft, mileageRate: Number(event.target.value) })} /></Field></div>
        </FormSection>
        <FormSection title="Expense categories" description="Disabled categories are no longer offered on new claims. Edit subcategories on the Categories tab.">
          <ul className="divide-y divide-gray-200">{categories.map((category, index) => {
            const enabled = category.active !== false;
            return <li key={category.name} className="flex items-center justify-between gap-4 py-3">
              <div className="min-w-0"><p className={`font-medium ${enabled ? '' : 'text-gray-500 line-through'}`}>{category.name}</p><p className="ui-field-hint">{category.subCategories.length} {category.subCategories.length === 1 ? 'subcategory' : 'subcategories'}{enabled ? '' : ' · Disabled'}</p></div>
              <button type="button" className="ui-button ui-button-secondary" aria-label={`${enabled ? 'Disable' : 'Enable'} ${category.name}`} onClick={() => toggleCategory(index)}>{enabled ? 'Disable' : 'Enable'}</button>
            </li>;
          })}</ul>
          <div className="grid sm:grid-cols-[1fr_1fr_auto] gap-4 items-end mt-5 pt-5 border-t border-gray-200">
            <Field label="New category" htmlFor="policy-new-category"><input id="policy-new-category" className="ui-control" value={newCategory.name} placeholder="For example, Client travel" onChange={event => setNewCategory({ ...newCategory, name: event.target.value })} /></Field>
            <Field label="Subcategories" htmlFor="policy-new-subcategories"><input id="policy-new-subcategories" className="ui-control" value={newCategory.subCategories} placeholder="Comma-separated, for example Taxi, Train" onChange={event => setNewCategory({ ...newCategory, subCategories: event.target.value })} /></Field>
            <button type="button" className="ui-button ui-button-secondary" onClick={addCategory}><Plus size={15} />Add category</button>
          </div>
        </FormSection>
        <FormSection title="Exchange rates" description="INR for one unit of each currency, used to convert foreign expenses. Leave both empty to use live rates.">
          <div className="grid sm:grid-cols-2 gap-5">{RATE_CURRENCIES.map(currency => <Field key={currency} label={`1 ${currency} in INR`} htmlFor={`rate-${currency}`}><input id={`rate-${currency}`} className="ui-control" type="number" min="0.0001" step="any" placeholder="Live rate" value={rates[currency]} onChange={event => setRates({ ...rates, [currency]: event.target.value })} /></Field>)}</div>
        </FormSection>
        <FormSection title="Required receipts" description="Enter comma-separated document labels. Employees use these labels when attaching receipts."><div className="grid sm:grid-cols-2 gap-5">{['default', 'flight', 'train', 'meal', 'lodging', 'local_travel', 'mileage', 'admin_misc'].map(type => <Field key={type} label={type.replaceAll('_', ' ')} htmlFor={`documents-${type}`}><input id={`documents-${type}`} className="ui-control" value={(draft.requiredDocuments?.[type] || []).join(', ')} onChange={event => setDraft({ ...draft, requiredDocuments: { ...draft.requiredDocuments, [type]: event.target.value.split(',').map(label => label.trim()).filter(Boolean) } })} /></Field>)}</div></FormSection>
        <FormSection title="When a claim breaks a rule" description="Choose whether to block submission or leave a warning for the reviewer."><div className="grid sm:grid-cols-2 gap-5"><Field label="Missing required receipts" htmlFor="rule-missingDocuments"><select id="rule-missingDocuments" className="ui-control" value={draft.rulesBehavior?.missingDocuments || 'hard'} onChange={event => setDraft({ ...draft, rulesBehavior: { ...draft.rulesBehavior, missingDocuments: event.target.value } })}><option value="hard">Block submission</option><option value="soft">Warn the reviewer</option></select></Field></div></FormSection>
        <div className="ui-form-actions"><button type="button" className="ui-button ui-button-secondary" disabled={saving} onClick={() => resetDraft(currentPolicy)}><RotateCcw size={15} />Reset changes</button><button className="ui-button ui-button-primary" disabled={saving}><Save size={15} />{saving ? 'Saving policy…' : 'Save policy'}</button></div>
        <FormSection title="Version history" description="Every save keeps a new version. The newest is in use.">
          {historyLoading ? <p role="status" className="ui-field-hint">Loading versions…</p> : historyFailed ? <p role="alert" className="ui-field-hint">The version history could not be loaded.</p> : !versions.length ? <p className="ui-field-hint">No saved versions yet.</p> :
            <div className="overflow-x-auto max-h-96 overflow-y-auto"><table className="ui-table ui-table-cards min-w-full">
              <thead className="ui-table-head"><tr><th className="ui-table-th text-left">Saved on</th><th className="ui-table-th text-left">Saved by</th><th className="ui-table-th text-left">Version</th></tr></thead>
              <tbody>{versions.map((version, index) => <tr key={version._id}>
                <td className="ui-table-td" data-label="Saved on">{new Date(version.createdAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}{index === 0 && <span className="ml-2 rounded-full bg-green-100 px-2 py-0.5 text-xs font-medium text-green-800">In use</span>}</td>
                <td className="ui-table-td" data-label="Saved by">{version.updatedBy?.name || 'System'}</td>
                <td className="ui-table-td ui-break-anywhere" data-label="Version">{version.version}</td>
              </tr>)}</tbody>
            </table></div>}
        </FormSection>
      </div>
      <aside className="ui-summary"><h2 className="ui-summary-heading">Policy settings</h2><div className="ui-summary-content"><div className="ui-summary-row"><span>Last updated</span><strong>{currentPolicy.updatedAt ? new Date(currentPolicy.updatedAt).toLocaleDateString('en-IN') : 'Today'}</strong></div><div className="ui-summary-row"><span>Currency</span><strong>Indian rupees</strong></div><div className="ui-summary-row"><span>Exchange rates</span><strong>{usesPolicyRates ? 'Set in policy' : 'Live'}</strong></div><div className="ui-summary-row"><span>Active categories</span><strong>{(currentPolicy.categoryDefinitions?.length ? currentPolicy.categoryDefinitions : categoryMaster).filter((category: Category) => category.active !== false).length}</strong></div></div><div className="ui-summary-help border-t border-gray-200"><h3>Make every rule clear</h3><p>Changes apply to future submissions and edited claims. Each save keeps a new policy version.</p><p className="mt-3">Use the default receipt label to define requirements for expenses without their own rule.</p></div></aside>
    </form>
  </div>;
}
