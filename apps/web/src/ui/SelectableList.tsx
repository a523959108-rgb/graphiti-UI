import { useRef, type KeyboardEvent, type ReactNode } from "react";

export function SelectableList<T>({
  items,
  getKey,
  selectedKey,
  onSelect,
  renderItem,
  label,
  renderLeading,
}: {
  items: T[];
  getKey: (item: T) => string;
  selectedKey: string | null;
  onSelect: (item: T) => void;
  renderItem: (item: T) => ReactNode;
  label: string;
  /** 行首控件，放在选项按钮外面，例如批量选择。 */
  renderLeading?: (item: T) => ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const focusIndex = Math.max(0, items.findIndex((item) => getKey(item) === selectedKey));

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const options = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? []);
    if (options.length === 0) return;
    const current = options.findIndex((option) => option === document.activeElement);
    const selected = options.findIndex((option) => option.getAttribute("aria-selected") === "true");
    const start = current >= 0 ? current : Math.max(selected, 0);
    let next = start;
    if (event.key === "ArrowDown") next = Math.min(options.length - 1, start + 1);
    else if (event.key === "ArrowUp") next = Math.max(0, start - 1);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = options.length - 1;
    else return;
    event.preventDefault();
    const option = options[next];
    const item = items[next];
    if (!option || !item) return;
    onSelect(item);
    option.focus();
  }

  return (
    <div ref={ref} className="ui-list" role="listbox" aria-label={label} onKeyDown={onKeyDown}>
      {items.map((item, index) => {
        const key = getKey(item);
        const selected = key === selectedKey;
        const option = (
          <button
            key={renderLeading ? undefined : key}
            type="button"
            role="option"
            aria-selected={selected}
            tabIndex={index === focusIndex ? 0 : -1}
            className={selected ? "ui-row is-selected" : "ui-row"}
            onClick={() => onSelect(item)}
          >
            {renderItem(item)}
          </button>
        );
        if (!renderLeading) return option;
        return (
          <div key={key} className="ui-row-line">
            {renderLeading(item)}
            {option}
          </div>
        );
      })}
    </div>
  );
}
