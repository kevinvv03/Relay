export function retainedScope(sections: string[], prior?: string[]) {
  const remaining = new Set(prior);
  return sections.flatMap((part, i) =>
    prior === undefined || remaining.delete(part) ? [i] : [],
  );
}

export function ScopeList({ sections, selected, onChange }: {
  sections: string[];
  selected: number[];
  onChange: (next: number[]) => void;
}) {
  return <>
    <p role="status">已选 {selected.length} / {sections.length} 个片段</p>
    <div className="scope-list">
      {sections.map((part, index) => (
        <label key={index} className="scope-row">
          <input type="checkbox" aria-label={"分享片段 " + (index + 1)} value={index}
            checked={selected.includes(index)}
            onChange={e => onChange(e.target.checked
              ? [...selected, index] : selected.filter(n => n !== index))} />
          <pre>{part}</pre>
        </label>
      ))}
    </div>
  </>;
}
