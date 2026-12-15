/** 批量 FLIP 动画（全局仅触发一次重排，避免拖拽卡顿） */
export function runFlipAnimation(
  elements: readonly HTMLElement[],
  rects: ReadonlyMap<HTMLElement, DOMRect>,
  container: HTMLElement,
  duration: string
): void {
  const moves: Array<[HTMLElement, number, number]> = [];
  for (let i = 0; i < elements.length; i++) {
    const el = elements[i]!;
    const oldRect = rects.get(el);
    if (!oldRect) continue;
    const newRect = el.getBoundingClientRect();
    const dx = oldRect.left - newRect.left;
    const dy = oldRect.top - newRect.top;
    if (dx || dy) moves.push([el, dx, dy]);
  }
  if (moves.length === 0) return;

  for (let i = 0; i < moves.length; i++) {
    const [el, dx, dy] = moves[i]!;
    el.style.transition = 'none';
    el.style.transform = `translate(${dx}px,${dy}px)`;
  }
  void container.offsetWidth;
  for (let i = 0; i < moves.length; i++) {
    const [el] = moves[i]!;
    el.style.transition = `transform ${duration} ease`;
    el.style.transform = '';
  }
}
