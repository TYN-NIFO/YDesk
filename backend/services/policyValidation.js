import Policy from "../models/Policy.js";
import { categoryMaster, validCategories, acceptedBusinessUnits } from "../lib/categoryMaster.js";
import { exchangeRates } from "./exchangeRates.js";

const money = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const round = value => Math.round((value + Number.EPSILON) * 100) / 100;
const DAY = 86400000;
const todayInIndia = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const lineType = (sub, item) => /flight|airfare|air ?ticket/.test(sub) ? 'flight'
  : /\b(train|rail|bus)\b/.test(sub) ? 'train'
  : /hotel|lodging/.test(sub) ? 'lodging'
  : /meal|breakfast|lunch|dinner|snack/.test(sub) ? 'meal'
  : item.type || 'default';

export const computeClaimTotals = async (claimData, policy) => {
  const items = claimData.lineItems || [];
  const rates = items.some(item => item.currency && item.currency !== 'INR') ? await exchangeRates(policy) : { INR: 1 };
  let grandTotal = 0;
  const totalsByHead = {};
  for (const item of items) {
    if (!money(item.amount) || item.amount <= 0 || !(rates[item.currency || 'INR'] > 0)) {
      throw Object.assign(new Error('Invalid amount or currency'), { status: 400 });
    }
    item.amountInINR = round((item.amount + (item.gstTotal || 0)) * rates[item.currency || 'INR']);
    grandTotal = round(grandTotal + item.amountInINR);
    totalsByHead[item.subCategory] = round((totalsByHead[item.subCategory] || 0) + item.amountInINR);
  }
  let advancesTotal = 0;
  for (const advance of claimData.advances || []) {
    if (!money(advance.amount)) throw Object.assign(new Error('Advances must be non-negative numbers'), { status: 400 });
    advancesTotal = round(advancesTotal + advance.amount);
  }
  if (advancesTotal > grandTotal) throw Object.assign(new Error('Advances cannot exceed the expense total'), { status: 400 });
  return { grandTotal, advancesTotal, netPayable: round(grandTotal - advancesTotal), totalsByHead };
};

export const validateAgainstPolicy = async (data, policy, { checkDocuments = true } = {}) => {
  const violations = [];
  const add = (code, message, level = 'error') => violations.push({ code, message, level });
  const categories = policy.claimCategories?.length ? policy.claimCategories : validCategories;
  if (!categories.includes(data.category)) add('INVALID_CATEGORY', 'Choose an active expense category');
  if (!acceptedBusinessUnits.includes(data.businessUnit)) add('INVALID_BUSINESS_UNIT', 'Choose a valid business unit');
  if (!Array.isArray(data.lineItems) || !data.lineItems.length || data.lineItems.length > 15) {
    add('INVALID_ITEMS', 'Provide between 1 and 15 expense line items');
  } else {
    // One day of tolerance so a late-evening expense is never refused because of time zones.
    const latestDate = Date.parse(todayInIndia()) + 2 * DAY;
    for (const [index, item] of data.lineItems.entries()) {
      const prefix = `Line ${index + 1}: `;
      if (!money(item.amount) || item.amount <= 0) add('INVALID_AMOUNT', prefix + 'amount must be a positive number');
      if (item.amountInINR !== undefined && (!money(item.amountInINR) || item.amountInINR <= 0)) add('INVALID_INR', prefix + 'INR amount must be positive');
      if (!['INR', 'USD', 'EUR'].includes(item.currency === undefined ? 'INR' : item.currency)) add('INVALID_CURRENCY', prefix + 'unsupported currency');
      if (!item.date || Number.isNaN(Date.parse(item.date))) add('INVALID_DATE', prefix + 'provide a valid expense date');
      else if (Date.parse(item.date) >= latestDate) add('INVALID_DATE', prefix + 'the expense date cannot be in the future');
      const definition = policy.categoryDefinitions?.find(category => category.name === data.category);
      if (definition && !definition.subCategories.some(subcategory => subcategory.name === item.subCategory)) add('INVALID_SUBCATEGORY', prefix + 'choose a subcategory in this category');
      // Without custom definitions, free-text subcategories stay allowed, but a built-in one must sit under its own category.
      const masterCategory = definition ? null : categoryMaster.find(category => category.subCategories.some(subcategory => subcategory.name === item.subCategory));
      if (masterCategory && masterCategory.name !== data.category) add('INVALID_SUBCATEGORY', prefix + 'choose a subcategory in this category');
      if (typeof item.subCategory !== 'string' || !item.subCategory.trim()) add('INVALID_SUBCATEGORY', prefix + 'choose a subcategory');
      if (typeof item.description !== 'string' || item.description.trim().length < 10) add('INVALID_DESCRIPTION', prefix + 'description must contain at least 10 characters');
      else if (item.description.length > 1000) add('INVALID_DESCRIPTION', prefix + 'description must be at most 1000 characters');
      if (item.gstTotal !== undefined && !money(item.gstTotal)) add('INVALID_GST', prefix + 'GST must be non-negative');
      const sub = String(item.subCategory || '').toLowerCase();
      const type = lineType(sub, item);
      // International tickets from foreign carriers carry no Indian GST, so only domestic flights need it.
      if (type === 'flight' && !sub.includes('international') && !(item.gstTotal > 0)) add('GST_REQUIRED', prefix + 'GST is required for flights');
      const required = policy.requiredDocuments?.[type] || policy.requiredDocuments?.default || [];
      if (checkDocuments && required.length) {
        const labels = new Set((item.attachments || []).map(file => file.label));
        const missing = required.filter(label => !labels.has(label));
        if (missing.length) add('MISSING_DOCUMENTS', prefix + 'attach: ' + missing.join(', '), policy.rulesBehavior?.missingDocuments === 'soft' ? 'warn' : 'error');
      }
      const cityClass = item.cityClass || data.cityClass || 'A';
      if (!['A', 'B', 'C'].includes(cityClass)) add('INVALID_CITY_CLASS', prefix + 'choose city class A, B or C');
      if (item.nights !== undefined && (!Number.isInteger(item.nights) || item.nights < 1 || item.nights > 365)) add('INVALID_NIGHTS', prefix + 'nights must be between 1 and 365');
      const mealType = item.mealType || ['breakfast', 'lunch', 'dinner', 'snack'].find(meal => sub.includes(meal)) || 'lunch';
      const cap = type === 'lodging' ? policy.lodgingCaps?.[cityClass] * (item.nights || 1) : type === 'meal' && mealType ? policy.mealCaps?.[cityClass]?.[mealType] : null;
      if (cap && item.amountInINR > cap) add('CAP_EXCEEDED', prefix + `amount exceeds the INR ${cap} policy cap`, policy.rulesBehavior?.capExceeded === 'hard' ? 'error' : 'warn');
    }
  }
  if (data.advances !== undefined && !Array.isArray(data.advances)) add('INVALID_ADVANCES', 'Advances must be a list');
  else for (const advance of data.advances || []) {
    if (!money(advance?.amount)) add('INVALID_ADVANCE', 'Advances must be non-negative numbers');
    else if (advance.date !== undefined && advance.date !== null && advance.date !== '' && Number.isNaN(Date.parse(advance.date))) add('INVALID_ADVANCE', 'Advances need a valid date');
  }
  return { isValid: !violations.some(item => item.level === 'error'), violations };
};

export const createDefaultPolicy = async () => Policy.create({
  claimCategories: validCategories,
  payoutChannels: ['Bank Transfer', 'Cash', 'Check']
});

export const getCurrentPolicy = async () => {
  return await Policy.findOne().sort({ createdAt: -1 }) || await createDefaultPolicy();
};

export const validateFileUpload = (file, policy) => {
  const violations = [];

  try {
    // Check file type
    const fileExtension = file.originalname.split(".").pop().toLowerCase();
    if (!policy.allowedFileTypes.includes(fileExtension)) {
      violations.push({
        code: "INVALID_FILE_TYPE",
        message: `File type not allowed. Allowed types: ${policy.allowedFileTypes.join(
          ", "
        )}`,
        level: "error",
      });
    }

    // Check file size
    const maxSizeBytes = (policy.maxFileSizeMB || 10) * 1024 * 1024;
    if (file.size > maxSizeBytes) {
      violations.push({
        code: "FILE_TOO_LARGE",
        message: `File size exceeds limit of ${policy.maxFileSizeMB || 10}MB`,
        level: "error",
      });
    }

    return {
      isValid: violations.length === 0,
      violations,
    };
  } catch (error) {
    console.error("File validation error:", error);
    violations.push({
      code: "VALIDATION_ERROR",
      message: "Error during file validation",
      level: "error",
    });

    return {
      isValid: false,
      violations,
    };
  }
};
