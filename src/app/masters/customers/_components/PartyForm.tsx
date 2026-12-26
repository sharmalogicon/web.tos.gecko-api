"use client";
import React from 'react';
import { ApiError } from '@/lib/api/problem';
import Link from 'next/link';
import { CREDIT_RULE_HINT, PARTY_ROLES, customerTermsOf, isThaiTaxId, type PartyDetail, type PartyRole, type SavePartyRequest } from '@/lib/api/parties';
import { useCommercialVocabulary } from '@/lib/api/charge-codes';

/** The editable fields, as strings — what the inputs hold. */
export interface PartyFormValue {
  nameEn: string;
  nameLocal: string;
  shortName: string;
  taxId: string;
  branchNo: string;
  address: string;
  address2: string;
  city: string;
  state: string;
  postcode: string;
  phone: string;
  email: string;
  website: string;
  registrationNo: string;
  /** '' = let the API choose (the company's currency) on create; unchanged on edit. */
  defaultCurrency: string;
  remarks: string;
  /** '' = not set. Only meaningful for a CUSTOMER. */
  longStandingDays: string;
  roles: PartyRole[];
  isActive: boolean;
  /**
   * CUSTOMER billing terms. `termsServed` is false when the API returned none
   * of them: the section is then read-only and nothing is sent, so an edit is
   * never silently dropped.
   */
  termsServed: boolean;
  paymentTerm: string;
  creditTermDays: string;
  creditLimit: string;
  creditLimitCurrency: string;
  tierCode: string;
  isVatRegistered: boolean;
  withholdingTaxCode: string;
}

export const EMPTY_PARTY: PartyFormValue = {
  nameEn: '', nameLocal: '', shortName: '', taxId: '', branchNo: '00000',
  address: '', address2: '', city: '', state: '', postcode: '', phone: '', email: '',
  website: '', registrationNo: '', defaultCurrency: '', remarks: '', longStandingDays: '',
  roles: ['CUSTOMER'], isActive: true,
  termsServed: false, paymentTerm: 'CASH', creditTermDays: '', creditLimit: '', creditLimitCurrency: '',
  tierCode: '', isVatRegistered: true, withholdingTaxCode: '',
};

export function formFromParty(p: PartyDetail): PartyFormValue {
  return {
    nameEn: p.nameEn, nameLocal: p.nameLocal ?? '', shortName: p.shortName ?? '',
    taxId: p.taxId ?? '', branchNo: p.branchNo ?? '',
    address: p.address ?? '', address2: p.address2 ?? '', city: p.city ?? '', state: p.state ?? '',
    postcode: p.postcode ?? '', phone: p.phone ?? '', email: p.email ?? '',
    website: p.website ?? '', registrationNo: p.registrationNo ?? '', defaultCurrency: p.defaultCurrency ?? '',
    remarks: p.remarks ?? '',
    longStandingDays: p.longStandingDays == null ? '' : String(p.longStandingDays),
    roles: p.roles, isActive: p.isActive,
    ...termsFromParty(p),
  };
}

function termsFromParty(p: PartyDetail) {
  const t = customerTermsOf(p);
  return {
    termsServed: t !== null,
    paymentTerm: t?.defaultPaymentTerm ?? 'CASH',
    creditTermDays: t?.creditTermDays == null ? '' : String(t.creditTermDays),
    creditLimit: t?.creditLimit == null ? '' : String(t.creditLimit),
    creditLimitCurrency: t?.creditLimitCurrency ?? '',
    tierCode: t?.tierCode ?? '',
    isVatRegistered: t?.isVatRegistered ?? true,
    withholdingTaxCode: t?.withholdingTaxCode ?? '',
  };
}

/** The billing terms for the PUT body: only for a customer whose terms the API serves. */
function termsRequest(f: PartyFormValue): Partial<SavePartyRequest> {
  if (!f.termsServed || !f.roles.includes('CUSTOMER')) return {};
  const limit = f.creditLimit.trim();
  return {
    defaultPaymentTerm: f.paymentTerm,
    creditTermDays: f.creditTermDays.trim() ? Number(f.creditTermDays) : null,
    creditLimit: limit ? Math.round(Number(limit) * 100) / 100 : null,
    creditLimitCurrency: limit ? (f.creditLimitCurrency.trim().toUpperCase() || null) : null,
    ...(f.tierCode.trim() ? { tierCode: f.tierCode.trim().toUpperCase() } : {}),
    isVatRegistered: f.isVatRegistered,
    withholdingTaxCode: f.withholdingTaxCode || null,
  };
}

/**
 * Empty inputs are sent as '' so a PUT really clears the optional extras — except
 * the currency: an empty one is not sent (the API defaults it on create and keeps
 * it on edit), because a customer without a currency cannot be invoiced.
 */
export function requestFromForm(f: PartyFormValue, rowVersion?: string,
  /** `terms: false` — the user lacks mdm.customer.credit: the billing terms are not sent at all. */
  opts: { terms?: boolean } = {}): SavePartyRequest {
  return {
    // The API requires nameEn; a customer keyed in Thai only carries its Thai
    // name there, so lists, pickers and documents still have a name to show.
    nameEn: f.nameEn.trim() || f.nameLocal.trim(),
    nameLocal: f.nameLocal.trim(),
    shortName: f.shortName.trim(),
    taxId: f.taxId.trim(),
    branchNo: f.branchNo.trim(),
    address: f.address.trim(),
    address2: f.address2.trim(),
    city: f.city.trim(),
    state: f.state.trim(),
    postcode: f.postcode.trim(),
    phone: f.phone.trim(),
    email: f.email.trim(),
    website: f.website.trim(),
    registrationNo: f.registrationNo.trim(),
    remarks: f.remarks.trim(),
    defaultCurrency: f.defaultCurrency.trim() ? f.defaultCurrency.trim().toUpperCase() : undefined,
    // Only sent for a customer — the API 400s it on any other role. Omitted
    // when blank so an existing value is left alone; 0 is how it is cleared.
    longStandingDays: f.roles.includes('CUSTOMER') && f.longStandingDays.trim()
      ? Number(f.longStandingDays) : undefined,
    roles: f.roles,
    isActive: f.isActive,
    ...(opts.terms === false ? {} : termsRequest(f)),
    rowVersion,
  };
}

/**
 * Client-side checks that mirror the API; the API stays the authority. On edit,
 * pass the stored values: like the API, only a CHANGED tax id / branch is
 * format-checked, so a migrated legacy value does not block an unrelated edit.
 */
export function localErrors(f: PartyFormValue, original?: PartyFormValue | null): Record<string, string> {
  const errors: Record<string, string> = {};
  // Either name will do (owner 2026-12-15): a Thai-only customer is keyed in Thai,
  // and the "English" box takes any language. Only both blank is refused.
  if (!f.nameEn.trim() && !f.nameLocal.trim()) errors.nameEn = 'Key the customer name.';
  const tax = f.taxId.trim();
  if (tax && tax !== original?.taxId && !isThaiTaxId(tax)) errors.taxId = 'A Thai tax id is exactly 13 digits.';
  const branch = f.branchNo.trim();
  if (branch && branch !== original?.branchNo && !/^\d{1,10}$/.test(branch)) errors.branchNo = 'Digits only — 00000 is the head office.';
  const email = f.email.trim();
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) errors.email = 'Not an e-mail address.';
  const currency = f.defaultCurrency.trim();
  if (currency && !/^[A-Za-z]{3}$/.test(currency)) errors.defaultCurrency = 'A 3-letter currency code, e.g. THB.';
  if (f.remarks.trim().length > 1000) errors.remarks = 'At most 1,000 characters.';
  if (f.roles.length === 0) errors.roles = 'Pick at least one role.';
  // A customer needs an address (KORAKIT 2026-12-16). Like the API, an edit is
  // checked only when the address changes or the party has just become a
  // customer, so an old customer with no address can still have its phone fixed.
  const addressOf = (v: PartyFormValue) => [v.address, v.address2, v.city, v.state, v.postcode].map(x => x.trim()).join('|');
  const addressAsked = !original || !original.roles.includes('CUSTOMER') || addressOf(f) !== addressOf(original);
  if (f.roles.includes('CUSTOMER') && addressAsked && !f.address.trim()) errors.address = 'Address is required for a customer.';
  if (f.termsServed && f.roles.includes('CUSTOMER')) {
    const days = f.creditTermDays.trim();
    if (days && !(/^\d+$/.test(days) && Number(days) <= 365)) errors.creditTermDays = '0 to 365 days.';
    const limit = f.creditLimit.trim();
    if (limit && !/^\d+(\.\d{1,2})?$/.test(limit)) errors.creditLimit = 'An amount of 0 or more, at most 2 decimals.';
    const cur = f.creditLimitCurrency.trim();
    if (cur && !/^[A-Za-z]{3}$/.test(cur)) errors.creditLimitCurrency = 'A 3-letter currency code, e.g. THB.';
    if (f.tierCode.trim().length > 20) errors.tierCode = 'At most 20 characters.';
  }
  return errors;
}

/** A customer's name and address must be unique (KORAKIT 2026-12-16). */
const UNIQUE_HINT = 'Must be unique: another customer with the same name / address is refused (spaces, commas and full stops are ignored).';

/**
 * "Open {code}" for each customer a 409 DUPLICATE_NAME / DUPLICATE_ADDRESS
 * names, for the error banner's action slot.
 */
export function DuplicateLinks({ codes }: { codes: string[] | null }) {
  if (!codes || codes.length === 0) return null;
  return (
    <>
      {codes.map(c => (
        <Link key={c} href={`/masters/customers/${encodeURIComponent(c)}`} className="gecko-error-banner-link">
          Open {c}
        </Link>
      ))}
    </>
  );
}

function Field({ label, required, hint, error, children, span }: {
  label: string; required?: boolean; hint?: string; error?: string; children: React.ReactNode; span?: number;
}) {
  return (
    <div style={span ? { gridColumn: `span ${span}` } : undefined}>
      <label className={`gecko-label${required ? ' gecko-label-required' : ''}`}>{label}</label>
      {children}
      {error
        ? <div style={{ marginTop: 3, fontSize: 11, color: 'var(--gecko-error-600)' }}>{error}</div>
        : hint ? <div className="gecko-cell-meta" style={{ marginTop: 3, fontSize: 11 }}>{hint}</div> : null}
    </div>
  );
}

function SectionHead({ children }: { children: React.ReactNode }) {
  return (
    <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--gecko-text-secondary)', marginBottom: 12 }}>
      {children}
    </div>
  );
}

/**
 * The customer form, shared by "New customer" and the detail page's Edit mode.
 * `showErrors` switches on the local checks after the first submit attempt;
 * `apiError` carries the server's field errors (400) on top.
 */
export function PartyForm({ value, original, onChange, showErrors, apiError, mode, canCredit = true }: {
  value: PartyFormValue;
  /** The stored values, on edit. */
  original?: PartyFormValue | null;
  onChange: (next: PartyFormValue) => void;
  showErrors: boolean;
  apiError: ApiError | null;
  mode: 'create' | 'edit';
  /** mdm.customer.credit: without it payment term, credit, tier and withholding tax are read-only. */
  canCredit?: boolean;
}) {
  const local = showErrors ? localErrors(value, original) : {};
  const err = (name: string) => local[name] ?? apiError?.forField(name);
  const set = (patch: Partial<PartyFormValue>) => onChange({ ...value, ...patch });
  const input = (name: keyof PartyFormValue, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <input
      className={`gecko-input${err(name) ? ' gecko-input-error' : ''}`}
      value={value[name] as string}
      onChange={e => set({ [name]: e.target.value } as Partial<PartyFormValue>)}
      {...props}
    />
  );
  const isCustomer = value.roles.includes('CUSTOMER');
  const toggleRole = (role: PartyRole) =>
    set({ roles: value.roles.includes(role) ? value.roles.filter(r => r !== role) : [...value.roles, role] });

  return (
    <div className="gecko-stack gecko-stack-xl">
      <div>
        <SectionHead>Identity</SectionHead>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 16 }}>
          <Field label="Name" error={err('nameEn')} span={2} hint={isCustomer ? UNIQUE_HINT : undefined}>
            {input('nameEn', { placeholder: 'e.g. Thai Agro Export Co., Ltd.', maxLength: 255, autoFocus: mode === 'create' })}
          </Field>
          <Field label="Name (official receipts)" hint="Legal name as printed on the tax invoice" error={err('nameLocal')} span={2}>
            {input('nameLocal', { placeholder: 'เช่น บริษัท ไทย อะโกร เอ็กซ์ปอร์ต จำกัด', maxLength: 255, lang: 'th' })}
          </Field>
          <Field label="Tax ID" hint="13 digits" error={err('taxId')}>
            {input('taxId', { inputMode: 'numeric', maxLength: 13, placeholder: '0105539900112', className: `gecko-input gecko-text-mono${err('taxId') ? ' gecko-input-error' : ''}` })}
          </Field>
          <Field label="Tax branch" hint="00000 = head office" error={err('branchNo')}>
            {input('branchNo', { inputMode: 'numeric', maxLength: 10, className: `gecko-input gecko-text-mono${err('branchNo') ? ' gecko-input-error' : ''}` })}
          </Field>
          <Field label="Short name" hint="What the gate screen shows" error={err('shortName')}>
            {input('shortName', { maxLength: 60 })}
          </Field>
          <Field label="Registration no." hint="DBD number, if different from the tax id" error={err('registrationNo')}>
            {input('registrationNo', { maxLength: 100, className: `gecko-input gecko-text-mono${err('registrationNo') ? ' gecko-input-error' : ''}` })}
          </Field>
          <Field label="Currency" hint={mode === 'create' ? "Blank = the company's currency (THB)" : 'ISO code, e.g. THB'} error={err('defaultCurrency')}>
            {input('defaultCurrency', { maxLength: 3, placeholder: 'THB', style: { textTransform: 'uppercase' }, className: `gecko-input gecko-text-mono${err('defaultCurrency') ? ' gecko-input-error' : ''}` })}
          </Field>
        </div>
      </div>

      <div>
        <SectionHead>Roles</SectionHead>
        <div className="gecko-row gecko-row-wrap" style={{ gap: 8 }}>
          {PARTY_ROLES.map(r => {
            const on = value.roles.includes(r.value);
            return (
              <button
                key={r.value}
                type="button"
                aria-pressed={on}
                onClick={() => toggleRole(r.value)}
                className={`gecko-btn gecko-btn-sm ${on ? 'gecko-btn-primary' : 'gecko-btn-outline'}`}
              >
                {on ? '✓ ' : ''}{r.label}
              </button>
            );
          })}
        </div>
        {err('roles') && <div style={{ marginTop: 3, fontSize: 11, color: 'var(--gecko-error-600)' }}>{err('roles')}</div>}
        {mode === 'edit' && (
          <div className="gecko-cell-meta" style={{ marginTop: 6, fontSize: 11 }}>
            Removing a role keeps its settings in history; adding it back restores them.
          </div>
        )}
      </div>

      <div>
        <SectionHead>Address &amp; contact</SectionHead>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 16 }}>
          <Field label="Address" required={isCustomer} error={err('address')} span={2}
            hint={isCustomer ? UNIQUE_HINT : undefined}>{input('address', { maxLength: 255 })}</Field>
          <Field label="Address line 2" error={err('address2')} span={2}>{input('address2', { maxLength: 255 })}</Field>
          <Field label="City / District" error={err('city')}>{input('city', { maxLength: 100 })}</Field>
          <Field label="Province" error={err('state')}>{input('state', { maxLength: 100 })}</Field>
          <Field label="Postcode" error={err('postcode')}>{input('postcode', { maxLength: 25 })}</Field>
          <Field label="Phone" error={err('phone')}>{input('phone', { maxLength: 50, type: 'tel' })}</Field>
          <Field label="E-mail" error={err('email')}>{input('email', { maxLength: 255, type: 'email' })}</Field>
          <Field label="Website" error={err('website')}>{input('website', { maxLength: 500, type: 'url', placeholder: 'https://' })}</Field>
          {/* Recorded only — nothing at the gate acts on it yet. */}
          {value.roles.includes('CUSTOMER') && (
            <Field label="Long-standing after (days)" hint="Recorded for reporting; the gate does not enforce it" error={err('longStandingDays')}>
              {input('longStandingDays', { type: 'number', min: 0, max: 3650, placeholder: 'none' })}
            </Field>
          )}
        </div>
      </div>

      {mode === 'edit' && value.roles.includes('CUSTOMER') && (
        <CustomerTermsSection value={value} set={set} err={err} canCredit={canCredit} />
      )}

      <div>
        <SectionHead>Remarks</SectionHead>
        <Field label="Remarks" hint="Internal note — never printed on documents" error={err('remarks')}>
          <textarea
            className={`gecko-input${err('remarks') ? ' gecko-input-error' : ''}`}
            rows={3}
            maxLength={1000}
            value={value.remarks}
            onChange={e => set({ remarks: e.target.value })}
            style={{ resize: 'vertical', minHeight: 64 }}
          />
        </Field>
      </div>

      {mode === 'edit' && (
        <label className="gecko-row" style={{ gap: 8, fontSize: 13 }}>
          <input type="checkbox" checked={value.isActive} onChange={e => set({ isActive: e.target.checked })} />
          Active — inactive customers stay on file but are not offered for new work
        </label>
      )}
    </div>
  );
}

/**
 * CUSTOMER BILLING TERMS — the customer role's payment term, credit and tax
 * settings. Read-only (with a note) when the API does not serve them yet.
 */
function CustomerTermsSection({ value, set, err, canCredit }: {
  value: PartyFormValue;
  set: (patch: Partial<PartyFormValue>) => void;
  err: (name: string) => string | undefined;
  canCredit: boolean;
}) {
  const { data: vocabulary } = useCommercialVocabulary();
  const wht = (vocabulary?.taxCodes ?? []).filter(t => t.taxType === 'WITHHOLDING');
  const off = !value.termsServed || !canCredit;
  const cls = (name: string, extra = '') => `gecko-input${extra}${err(name) ? ' gecko-input-error' : ''}`;
  return (
    <div>
      <SectionHead>Customer billing terms</SectionHead>
      {!value.termsServed ? (
        <div className="gecko-cell-meta gecko-party-terms-note">
          The API does not return this customer&apos;s billing terms yet, so they cannot be changed here.
        </div>
      ) : !canCredit && (
        <div className="gecko-cell-meta gecko-party-terms-note">
          Changing payment term, credit, tier or withholding tax needs the customer credit right (mdm.customer.credit).
        </div>
      )}
      <div className="gecko-party-terms-grid">
        <Field label="Payment term" hint={CREDIT_RULE_HINT} error={err('defaultPaymentTerm')}>
          <select className={cls('defaultPaymentTerm')} disabled={off} value={value.paymentTerm}
            onChange={e => set({ paymentTerm: e.target.value })}>
            <option value="CASH">Cash customer</option>
            <option value="CREDIT">Credit customer</option>
          </select>
        </Field>
        <Field label="Credit days" hint="0 to 365; blank = none" error={err('creditTermDays')}>
          <input className={cls('creditTermDays', ' gecko-text-mono')} disabled={off} inputMode="numeric" maxLength={3}
            placeholder="—" value={value.creditTermDays} onChange={e => set({ creditTermDays: e.target.value })} />
        </Field>
        <Field label="Credit limit" hint="Blank = no limit" error={err('creditLimit')}>
          <input className={cls('creditLimit', ' gecko-text-mono')} disabled={off} inputMode="decimal"
            placeholder="—" value={value.creditLimit} onChange={e => set({ creditLimit: e.target.value })} />
        </Field>
        <Field label="Credit limit currency" hint="Blank = the customer's currency" error={err('creditLimitCurrency')}>
          <input className={cls('creditLimitCurrency', ' gecko-text-mono gecko-input-upper')} disabled={off} maxLength={3}
            placeholder={value.defaultCurrency || 'THB'} value={value.creditLimitCurrency}
            onChange={e => set({ creditLimitCurrency: e.target.value })} />
        </Field>
        <Field label="Tier" hint="e.g. STANDARD" error={err('tierCode')}>
          <input className={cls('tierCode', ' gecko-text-mono gecko-input-upper')} disabled={off} maxLength={20}
            placeholder="STANDARD" value={value.tierCode} onChange={e => set({ tierCode: e.target.value })} />
        </Field>
        <Field label="Withholding tax" error={err('withholdingTaxCode')}>
          <select className={cls('withholdingTaxCode')} disabled={off} value={value.withholdingTaxCode}
            onChange={e => set({ withholdingTaxCode: e.target.value })}>
            <option value="">None</option>
            {value.withholdingTaxCode && !wht.some(t => t.code === value.withholdingTaxCode) && (
              <option value={value.withholdingTaxCode}>{value.withholdingTaxCode}</option>
            )}
            {wht.map(t => <option key={t.code} value={t.code}>{t.code} · {t.ratePct}%</option>)}
          </select>
        </Field>
        <label className="gecko-row gecko-party-terms-check">
          <input type="checkbox" disabled={off} checked={value.isVatRegistered}
            onChange={e => set({ isVatRegistered: e.target.checked })} />
          VAT registered
        </label>
      </div>
    </div>
  );
}
