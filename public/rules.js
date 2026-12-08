export const presets = {
  standard: { label: 'Standard', dice: 5, wild: false, exact: false, description: 'Five dice. Only the face you bid counts.' },
  wild: { label: 'Wild Ones', dice: 5, wild: true, exact: false, description: 'Ones count as any face, with special raises for bids on ones.' },
  quick: { label: 'Quick Play', dice: 3, wild: false, exact: true, description: 'Three dice. Call Exact to win back a die.' },
  custom: { label: 'Custom', description: 'Pick the starting dice, Wild Ones, and Exact calls.' },
};

export function canBid(last, quantity, face, total, wild) {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > total ||
      !Number.isInteger(face) || face < 1 || face > 6) return false;
  if (!last) return !wild || face !== 1;
  if (wild && last.face !== 1 && face === 1) return quantity >= Math.ceil(last.quantity / 2);
  if (wild && last.face === 1 && face !== 1) return quantity >= last.quantity * 2 + 1;
  return quantity > last.quantity || (quantity === last.quantity && face > last.face);
}

export function matches(face, die, wild) {
  return die === face || (wild && die === 1);
}

export function bidText({ quantity, face }) {
  return `${quantity} × ${face}`;
}
