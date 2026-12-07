/**
 * The browser's own colour picker, opened at a point on the page.
 *
 * A colour input has to be in the page to open, and its picker opens beside
 * it, so one is put where the click was, invisible, for as long as it is
 * needed. Every step of a drag in the picker is passed on as it happens, so
 * the body changes colour under it; what the picker settles on is the last.
 */
let open: HTMLInputElement | null = null;

export function pickColour(
  doc: Document,
  clientX: number,
  clientY: number,
  initial: string,
  onColour: (colour: string) => void,
): void {
  open?.remove();
  const input = doc.createElement('input');
  input.type = 'color';
  input.value = initial;
  input.className = 'colour-picker-anchor';
  input.style.left = `${clientX}px`;
  input.style.top = `${clientY}px`;
  input.tabIndex = -1;
  doc.body.append(input);
  open = input;

  input.addEventListener('input', () => onColour(input.value));
  input.addEventListener('change', () => {
    onColour(input.value);
    input.remove();
    if (open === input) open = null;
  });

  try {
    input.showPicker();
  } catch {
    // Where showPicker is refused or missing, a click on the input opens it.
    input.click();
  }
}
