// Category master: must stay identical to frontend/src/lib/categoryMaster.ts (tests/categoryMasterSync.test.js checks this).
export const categoryMaster = [
  {
    "name": "Travel & Lodging",
    "subCategories": [
      {
        "name": "Airfare – Domestic",
        "itc": "Eligible if business"
      },
      {
        "name": "Airfare – International",
        "itc": "Non-GST"
      },
      {
        "name": "Rail/Bus – Domestic",
        "itc": "Eligible"
      },
      {
        "name": "Local Transport (Taxi/Ride-hailing, Metro, Auto)",
        "itc": "Eligible if GST invoice"
      },
      {
        "name": "Fuel & Tolls (Personal Reimbursed)",
        "itc": "Generally NA"
      },
      {
        "name": "Hotel/Lodging – Domestic",
        "itc": "Eligible; capture GSTIN"
      },
      {
        "name": "Hotel/Lodging – International",
        "itc": "Non-GST"
      },
      {
        "name": "Meals – Travel",
        "itc": "Blocked; tag for T&E analytics"
      },
      {
        "name": "Visa/Travel Docs/Insurance",
        "itc": "NA/Non-GST"
      },
      {
        "name": "Foreign Exchange & Bank Fees",
        "itc": "Non-GST"
      }
    ]
  },
  {
    "name": "Client Entertainment & Business Meals",
    "subCategories": [
      {
        "name": "Client Meetings – Meals/Refreshments",
        "itc": "Blocked"
      },
      {
        "name": "Internal Team Meals (Non-travel)",
        "itc": "Blocked"
      }
    ],
    "notes": "F&B ITC is generally blocked unless mandated by law or onward supply."
  },
  {
    "name": "Employee Welfare & HR",
    "subCategories": [
      {
        "name": "Team Events / Celebrations",
        "itc": "Blocked"
      },
      {
        "name": "Gifts & Rewards (Staff)",
        "itc": "Blocked; track per employee for limits"
      },
      {
        "name": "Snacks & Pantry",
        "itc": "Blocked"
      },
      {
        "name": "Team Building Activities",
        "itc": "Not eligible"
      },
      {
        "name": "Employee Recognition/Awards",
        "itc": "Not eligible"
      },
      {
        "name": "Health & Wellness Programs",
        "itc": "Eligible"
      }
    ]
  },
  {
    "name": "Training & Development",
    "subCategories": [
      {
        "name": "Course/Certification Fees",
        "itc": "Eligible if business"
      },
      {
        "name": "Conference/Seminar/Workshop",
        "itc": "Eligible"
      },
      {
        "name": "Books/Reference Material",
        "itc": "Eligible"
      },
      {
        "name": "Exam Fees",
        "itc": "Non-GST/Eligible as exp"
      },
      {
        "name": "External Training/Courses",
        "itc": "Eligible"
      },
      {
        "name": "Certification Fees",
        "itc": "Eligible"
      },
      {
        "name": "Conference/Seminar Fees",
        "itc": "Eligible"
      }
    ]
  },
  {
    "name": "Marketing & Business Development",
    "subCategories": [
      {
        "name": "Events/Booths/Sponsorships",
        "itc": "Eligible"
      },
      {
        "name": "Digital Ads/Promotions",
        "itc": "Eligible"
      },
      {
        "name": "Design/Printing/Collateral",
        "itc": "Eligible"
      },
      {
        "name": "Client Gifts (Marketing)",
        "itc": "Blocked"
      },
      {
        "name": "Trade Shows/Exhibitions",
        "itc": "Eligible"
      },
      {
        "name": "Marketing Materials",
        "itc": "Eligible"
      },
      {
        "name": "Promotional Items",
        "itc": "Eligible"
      }
    ]
  },
  {
    "name": "Subscriptions & Memberships",
    "subCategories": [
      {
        "name": "Professional Body Memberships",
        "itc": "Blocked if personal; Eligible if org-level"
      },
      {
        "name": "SaaS/Tools – Sales & Marketing",
        "itc": "Eligible"
      },
      {
        "name": "SaaS/Tools – General/IT",
        "itc": "Eligible"
      },
      {
        "name": "Admin software subscription",
        "itc": "Eligible"
      },
      {
        "name": "Professional Memberships",
        "itc": "Eligible"
      },
      {
        "name": "Industry Publications",
        "itc": "Eligible"
      },
      {
        "name": "Online Services/Tools",
        "itc": "Eligible"
      }
    ]
  },
  {
    "name": "Office & Admin",
    "subCategories": [
      {
        "name": "Stationery & Office Supplies",
        "itc": "Eligible"
      },
      {
        "name": "Courier/Postage",
        "itc": "Eligible"
      },
      {
        "name": "Printing/Photocopy",
        "itc": "Eligible"
      },
      {
        "name": "Communication – Mobile/Data Reimbursement",
        "itc": "Eligible if GST bill to company GSTIN"
      },
      {
        "name": "Rent",
        "itc": "Eligible"
      }
    ]
  },
  {
    "name": "IT & Software",
    "subCategories": [
      {
        "name": "Software Licences (One-time)",
        "itc": "Eligible"
      },
      {
        "name": "Cloud Services",
        "itc": "Eligible"
      },
      {
        "name": "Peripherals & Small Hardware",
        "itc": "Eligible"
      },
      {
        "name": "IT Equipment (CapEx threshold)",
        "itc": "Capitalize if > policy; Eligible"
      },
      {
        "name": "Software Subscriptions (Recurring)",
        "itc": "Eligible"
      },
      {
        "name": "Hardware/Equipment",
        "itc": "Eligible"
      }
    ]
  },
  {
    "name": "Project / Client-Billable Expenses",
    "subCategories": [
      {
        "name": "Onsite Travel & Lodging (Billable)",
        "itc": "Mirror travel sub-cats"
      },
      {
        "name": "Third-party Tools (Short-term)",
        "itc": "Eligible"
      },
      {
        "name": "Project Incidentals (Supplies/consumables)",
        "itc": ""
      },
      {
        "name": "Client-specific Software/Tools",
        "itc": "Eligible"
      }
    ]
  },
  {
    "name": "Finance, Legal & Compliance",
    "subCategories": [
      {
        "name": "Bank Charges / Payment Gateway / FX Fees",
        "itc": "Non-GST"
      },
      {
        "name": "Professional Fees (CA/Legal)",
        "itc": "Eligible"
      },
      {
        "name": "Government Fees (ROC, Visa, Permit)",
        "itc": "Non-GST"
      },
      {
        "name": "GST/Taxes (Non-creditable)",
        "itc": "Tracking only; no ITC"
      },
      {
        "name": "Legal/Professional Services",
        "itc": "Eligible"
      },
      {
        "name": "Audit & Compliance Fees",
        "itc": "Eligible"
      },
      {
        "name": "Banking & Financial Services",
        "itc": "Eligible"
      }
    ]
  },
  {
    "name": "Advances & Reconciliations",
    "subCategories": [
      {
        "name": "Employee Advance – Travel"
      },
      {
        "name": "Employee Advance – General"
      },
      {
        "name": "Advance Settlement",
        "itc": "Contra"
      },
      {
        "name": "Travel Advance",
        "itc": ""
      },
      {
        "name": "Project Advance",
        "itc": ""
      },
      {
        "name": "Petty Cash Advance",
        "itc": ""
      }
    ]
  }
];

export const validCategories = categoryMaster.map((cat) => cat.name);

// Business units
export const validBusinessUnits = ["Client Space Travel", "General"];
// "Coinnovation" was renamed to "Client Space Travel"; existing claims still carry the old value, so it stays accepted.
export const acceptedBusinessUnits = [...validBusinessUnits, "Coinnovation"];
// The name to show for a stored value, so old and new claims read the same everywhere.
export const businessUnitLabel = (unit) => (unit === "Coinnovation" ? "Client Space Travel" : unit);
