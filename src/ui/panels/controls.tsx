import type { ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';

export interface ChoiceOption<T extends string | number> {
  readonly value: T;
  readonly label: string;
}

export interface ChoiceRowProps<T extends string | number> {
  readonly title: string;
  readonly items: readonly ChoiceOption<T>[];
  readonly current: T;
  readonly onPick: (value: T) => void;
  readonly note?: string;
}

export function ChoiceRow<T extends string | number>({
  title,
  items,
  current,
  onPick,
  note,
}: ChoiceRowProps<T>) {
  return (
    <div className="ark-sp-set-row">
      <div className="ark-sp-set-label">{title}</div>
      <div className="ark-sp-set-btns">
        {items.map((item) => {
          const active = item.value === current;
          return (
            <button
              key={String(item.value)}
              type="button"
              className={active ? 'ark-sp-set-on' : undefined}
              aria-pressed={active ? 'true' : 'false'}
              onClick={(event) => {
                event.stopPropagation();
                onPick(item.value);
              }}
            >
              {item.label}
            </button>
          );
        })}
      </div>
      {note ? <div className="ark-sp-set-hint ark-sp-set-note">{note}</div> : null}
    </div>
  );
}

export interface TextFieldRowProps {
  readonly title: string;
  readonly fieldName: string;
  readonly inputType: 'text' | 'password';
  readonly placeholder: string;
  readonly value: string;
  readonly onCommit: (val: string) => void;
  readonly note?: string;
}

export function TextFieldRow({
  title,
  fieldName,
  inputType,
  placeholder,
  value,
  onCommit,
  note,
}: TextFieldRowProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const el = inputRef.current;
    if (el !== null && el.value !== value) {
      el.value = value;
    }
  }, [value]);

  const inputId = `ark-sp-setting-${fieldName}`;

  return (
    <label className="ark-sp-set-row" htmlFor={inputId}>
      <div className="ark-sp-set-label">{title}</div>
      {inputType === 'password' ? (
        <input
          id={inputId}
          ref={inputRef}
          type="password"
          className="ark-sp-set-input"
          data-ark-setting={fieldName}
          placeholder={placeholder}
          defaultValue={value}
          spellcheck={false}
          autocomplete="off"
          onClick={(event) => event.stopPropagation()}
          onChange={(event) => {
            onCommit(event.currentTarget.value.trim());
          }}
        />
      ) : (
        <input
          id={inputId}
          ref={inputRef}
          type="text"
          className="ark-sp-set-input"
          data-ark-setting={fieldName}
          placeholder={placeholder}
          defaultValue={value}
          spellcheck={false}
          autocomplete="off"
          onClick={(event) => event.stopPropagation()}
          onChange={(event) => {
            onCommit(event.currentTarget.value.trim());
          }}
        />
      )}
      {note ? <div className="ark-sp-set-hint ark-sp-set-note">{note}</div> : null}
    </label>
  );
}

export interface ScopeSectionProps {
  readonly title: string;
  readonly badge: string;
  readonly scope: 'chat' | 'global';
  readonly children: ComponentChildren;
}

export function ScopeSection({ title, badge, scope, children }: ScopeSectionProps) {
  return (
    <section className={`ark-sp-scope-card ark-sp-scope-card--${scope}`} data-ark-scope={scope}>
      <div className="ark-sp-scope-card-head">
        <div className="ark-sp-set-heading">{title}</div>
        <span className={`ark-sp-scope-badge ark-sp-scope-badge--${scope}`}>{badge}</span>
      </div>
      {children}
    </section>
  );
}
