import { formatJsonForDisplay, type ReadableValue } from "./readable-data";

type ReadableDataProps = {
  value: unknown;
  title?: string;
  compact?: boolean;
  emptyText?: string;
  className?: string;
};

function ReadableValueView({ value }: { value: ReadableValue }) {
  if (value.type === "text") {
    return <span className={value.muted ? "readable-empty" : undefined}>{value.text}</span>;
  }
  if (value.type === "array") {
    return <ul className="readable-list">{value.items.map((item, index) =>
      <li key={index}><ReadableValueView value={item}/></li>,
    )}</ul>;
  }
  if (value.type === "mixed") {
    return <div className="readable-mixed">{value.items.map((item, index) =>
      <div className="readable-mixed-part" key={index}><ReadableValueView value={item}/></div>,
    )}</div>;
  }
  return <dl className="readable-fields">{value.fields.map((field) =>
    <div className="readable-field" key={field.key}>
      <dt>{field.label}</dt>
      <dd><ReadableValueView value={field.value}/></dd>
    </div>,
  )}</dl>;
}

export function ReadableData({
  value,
  title,
  compact = false,
  emptyText = "Not provided",
  className = "",
}: ReadableDataProps) {
  const formatted = formatJsonForDisplay(value, "", emptyText);
  const isStructured = formatted.type !== "text";
  const classNames = ["readable-data", compact ? "compact" : "", isStructured ? "structured" : "text", className]
    .filter(Boolean)
    .join(" ");

  return <div className={classNames}>
    {title && <strong className="readable-title">{title}</strong>}
    <ReadableValueView value={formatted}/>
  </div>;
}
