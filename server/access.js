// Per-person access rules shared by the API and the people list.
export const EXPENSE_ACCESS = ['none', 'view', 'edit'];

/** Expenses access for a user: admins always edit; otherwise the saved setting, or the role's default. */
export function expenseAccess(user) {
  if (!user) return 'none';
  if (user.role === 'admin') return 'edit';
  if (EXPENSE_ACCESS.includes(user.expense_access)) return user.expense_access;
  return user.role === 'manager' ? 'edit' : 'none';
}
