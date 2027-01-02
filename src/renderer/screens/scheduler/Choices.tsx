/** A short list of choices where each one needs a line of explanation. Native radio buttons, so the arrow keys work. */
import { For, type JSX } from 'solid-js';

export interface Choice<T extends string> {
  value: T;
  label: string;
  hint: string;
}

interface ChoicesProps<T extends string> {
  /** Groups the radio buttons, so the arrow keys move between them. */
  name: string;
  label: string;
  value: T;
  choices: Choice<T>[];
  onChange: (value: T) => void;
}

export function Choices<T extends string>(props: ChoicesProps<T>): JSX.Element {
  return (
    <div class="sch-field" role="radiogroup" aria-label={props.label}>
      <span class="sch-label">{props.label}</span>
      <For each={props.choices}>
        {choice => (
          <label class="sch-choice">
            <input
              type="radio"
              name={props.name}
              checked={props.value === choice.value}
              onChange={() => props.onChange(choice.value)}
            />
            <span>{choice.label}</span>
            <span class="sch-choice-hint">{choice.hint}</span>
          </label>
        )}
      </For>
    </div>
  );
}
