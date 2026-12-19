// Ready-made admin workflows. Each creates one task with its own checklist.
// subjectLabel: what the person types (e.g. the employee's name). null = no subject needed.
const T = (key, o) => ({ key, source: 'builtin', recurrence: 'none', labels: [key.replace(/_/g, '-')], department: '', estimate_minutes: null, reminder: 'none', ...o });

export const TEMPLATES = Object.fromEntries([
  T('onboarding', {
    name: 'Employee onboarding', group: 'People & HR', icon: 'user', category: 'hr', priority: 'high',
    description: 'Everything a new employee needs before and on day one.',
    titlePrefix: 'Onboard', subjectLabel: 'Employee name', subjectPlaceholder: 'e.g. Sara Khan', dueInDays: 5, department: 'HR', estimate_minutes: 240, reminder: '1d',
    checklist: ['Send offer letter and collect signed contract', 'Create email and accounts', 'Prepare laptop and accessories', 'Grant access to required tools',
      'Enable two-factor login', 'Share employee handbook and policies', 'Schedule welcome meeting with manager', 'Assign a buddy for the first month', 'Complete security awareness training'],
  }),
  T('offboarding', {
    name: 'Employee offboarding', group: 'People & HR', icon: 'lock', category: 'security', priority: 'urgent',
    description: 'Close access and collect assets so nothing is left open.',
    titlePrefix: 'Offboard', subjectLabel: 'Employee name', subjectPlaceholder: 'e.g. Ali Raza', dueInDays: 1, department: 'HR', estimate_minutes: 180, reminder: 'at_due',
    checklist: ['Disable all accounts and sign out sessions', 'Revoke building and VPN access', 'Transfer files and email ownership', 'Collect laptop, badge and devices',
      'Rotate shared passwords they knew', 'Process final pay and documents', 'Hold exit interview'],
  }),
  T('hiring', {
    name: 'Hire for a new role', group: 'People & HR', icon: 'users', category: 'hr', priority: 'medium',
    description: 'From job description to signed offer.',
    titlePrefix: 'Hire', subjectLabel: 'Job title', subjectPlaceholder: 'e.g. Office coordinator', dueInDays: 30, department: 'HR', estimate_minutes: 1200,
    checklist: ['Write and approve job description', 'Agree salary range and budget', 'Post the job on job boards', 'Shortlist candidates', 'Hold first interviews',
      'Hold final interviews', 'Check references', 'Send offer letter'],
  }),
  T('leave_request', {
    name: 'Leave / time-off request', group: 'People & HR', icon: 'calendar', category: 'hr', priority: 'low',
    description: 'Approve leave and arrange cover.',
    titlePrefix: 'Leave', subjectLabel: 'Employee and dates', subjectPlaceholder: 'e.g. Sara Khan, 3–7 March', dueInDays: 2, department: 'HR', estimate_minutes: 30,
    checklist: ['Check leave balance', 'Get manager approval', 'Arrange cover for their work', 'Update team calendar', 'Confirm with the employee'],
  }),
  T('device_setup', {
    name: 'Laptop / device setup', group: 'IT', icon: 'keyboard', category: 'it', priority: 'medium',
    description: 'Prepare a secure, ready-to-use device.',
    titlePrefix: 'Device setup', subjectLabel: 'For whom', subjectPlaceholder: 'e.g. Sara Khan (MacBook Air)', dueInDays: 3, department: 'IT', estimate_minutes: 120,
    checklist: ['Record serial number and asset tag', 'Install OS updates', 'Enable disk encryption', 'Install standard software', 'Install antivirus / endpoint protection',
      'Set up email and VPN', 'Hand over and get signature'],
  }),
  T('it_monthly', {
    name: 'Monthly IT health check', group: 'IT', icon: 'shield', category: 'it', priority: 'medium',
    description: 'Recurring security and backup checks.',
    titlePrefix: 'IT health check', subjectLabel: null, dueInDays: 7, recurrence: 'monthly', department: 'IT', estimate_minutes: 180, reminder: '1d',
    checklist: ['Verify backups restore correctly', 'Apply OS and software updates', 'Review admin accounts and access', 'Check disk space and server health', 'Review security alerts'],
  }),
  T('incident', {
    name: 'Security incident response', group: 'IT', icon: 'alert', category: 'security', priority: 'urgent',
    description: 'Contain, fix and learn from a security problem.',
    titlePrefix: 'Incident', subjectLabel: 'What happened', subjectPlaceholder: 'e.g. Phishing email clicked', dueInDays: 0, department: 'IT', estimate_minutes: 240, reminder: 'at_due',
    checklist: ['Contain: isolate affected accounts or devices', 'Reset passwords and sign out sessions', 'Collect evidence and logs', 'Tell management', 'Fix the root cause',
      'Inform affected people if required', 'Write a short incident report', 'Agree follow-up actions'],
  }),
  T('payroll', {
    name: 'Monthly payroll run', group: 'Finance', icon: 'clock', category: 'finance', priority: 'high',
    description: 'Prepare, approve and pay salaries on time.',
    titlePrefix: 'Payroll', subjectLabel: null, dueInDays: 5, recurrence: 'monthly', department: 'Finance', estimate_minutes: 240, reminder: '2d',
    checklist: ['Collect attendance and leave', 'Add new joiners and remove leavers', 'Calculate overtime and deductions', 'Get payroll approved', 'Send bank transfer',
      'Send payslips', 'File tax and social security'],
  }),
  T('purchase', {
    name: 'Purchase request', group: 'Finance', icon: 'tag', category: 'finance', priority: 'medium',
    description: 'Get approval and buy equipment or software.',
    titlePrefix: 'Purchase', subjectLabel: 'What are you buying?', subjectPlaceholder: 'e.g. 2 laptops for design team', dueInDays: 3, department: 'Finance', estimate_minutes: 90,
    checklist: ['Collect 2-3 quotes', 'Get manager approval', 'Raise purchase order', 'Receive and verify items', 'Record invoice and asset tag'],
  }),
  T('expense_claim', {
    name: 'Expense claim', group: 'Finance', icon: 'download', category: 'finance', priority: 'low',
    description: 'Check and reimburse an employee expense.',
    titlePrefix: 'Expense claim', subjectLabel: 'Employee and amount', subjectPlaceholder: 'e.g. Ali Raza, taxi 2,500', dueInDays: 5, department: 'Finance', estimate_minutes: 30,
    checklist: ['Check receipts are attached', 'Check it follows the expense policy', 'Get manager approval', 'Pay the employee', 'Record in accounts'],
  }),
  T('vendor_renewal', {
    name: 'Contract / subscription renewal', group: 'Finance', icon: 'repeat', category: 'finance', priority: 'high',
    description: 'Review a vendor before it renews automatically.',
    titlePrefix: 'Renew', subjectLabel: 'Vendor or service', subjectPlaceholder: 'e.g. Microsoft 365', dueInDays: 14, recurrence: 'yearly', department: 'Finance', estimate_minutes: 120, reminder: '1w',
    checklist: ['Check current usage and number of seats', 'Compare with alternatives', 'Negotiate price', 'Get approval', 'Renew or cancel before the deadline', 'Update the contract register'],
  }),
  T('office_move', {
    name: 'Office move / new desk setup', group: 'Office', icon: 'move', category: 'office', priority: 'medium',
    description: 'Move people, furniture and IT without downtime.',
    titlePrefix: 'Office move', subjectLabel: 'From → to', subjectPlaceholder: 'e.g. Floor 2 → Floor 5', dueInDays: 21, department: 'Admin', estimate_minutes: 960,
    checklist: ['Agree date and seating plan', 'Book movers', 'Order furniture and supplies', 'Plan network and power points', 'Tell staff and visitors',
      'Move equipment and test IT', 'Update address on website and documents'],
  }),
  T('maintenance', {
    name: 'Office maintenance request', group: 'Office', icon: 'settings', category: 'office', priority: 'medium',
    description: 'Fix something broken in the office.',
    titlePrefix: 'Fix', subjectLabel: 'What needs fixing', subjectPlaceholder: 'e.g. Meeting room AC not cooling', dueInDays: 2, department: 'Admin', estimate_minutes: 60,
    checklist: ['Describe the problem and take a photo', 'Call the contractor or landlord', 'Agree cost and time', 'Check the work is done', 'Close the request'],
  }),
  T('event', {
    name: 'Company event', group: 'Office', icon: 'sparkle', category: 'office', priority: 'medium',
    description: 'Plan a team event, dinner or celebration.',
    titlePrefix: 'Event', subjectLabel: 'Event name', subjectPlaceholder: 'e.g. Year-end dinner', dueInDays: 30, department: 'Admin', estimate_minutes: 600,
    checklist: ['Set budget and date', 'Book venue', 'Send invitations and collect RSVPs', 'Arrange food and dietary needs', 'Arrange transport', 'Prepare agenda',
      'Collect feedback afterwards'],
  }),
  T('travel', {
    name: 'Business travel booking', group: 'Office', icon: 'flag', category: 'office', priority: 'medium',
    description: 'Book flights, hotel and visas for a trip.',
    titlePrefix: 'Travel', subjectLabel: 'Who and where', subjectPlaceholder: 'e.g. Sara Khan to Dubai, 10–12 May', dueInDays: 7, department: 'Admin', estimate_minutes: 90,
    checklist: ['Get trip approved', 'Check passport and visa', 'Book flights', 'Book hotel', 'Arrange airport transfer', 'Send itinerary to the traveller'],
  }),
  T('audit_prep', {
    name: 'Quarterly compliance check', group: 'Compliance', icon: 'shield', category: 'security', priority: 'high',
    description: 'Make sure records and policies are audit-ready.',
    titlePrefix: 'Compliance check', subjectLabel: null, dueInDays: 14, recurrence: 'quarterly', department: 'Compliance', estimate_minutes: 480, reminder: '1w',
    checklist: ['Review user access to key systems', 'Check licences and contracts are up to date', 'Check data backups and retention', 'Review incidents since last check',
      'Update risk register', 'Sign off with management'],
  }),
  T('policy_review', {
    name: 'Yearly policy review', group: 'Compliance', icon: 'template', category: 'hr', priority: 'medium',
    description: 'Review and re-publish a company policy.',
    titlePrefix: 'Policy review', subjectLabel: 'Policy name', subjectPlaceholder: 'e.g. Leave policy', dueInDays: 30, recurrence: 'yearly', department: 'HR', estimate_minutes: 240,
    checklist: ['Read current policy', 'Check legal changes', 'Collect feedback from managers', 'Draft changes', 'Get approval', 'Publish and tell all staff', 'Collect acknowledgements'],
  }),
].map((t) => [t.key, t]));

export const TEMPLATE_GROUPS = ['People & HR', 'IT', 'Finance', 'Office', 'Compliance'];
