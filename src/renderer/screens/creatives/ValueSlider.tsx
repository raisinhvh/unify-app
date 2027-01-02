/** One value of a layer or an effect: its name, a slider and the number. Double click on the name puts it back to rest. */
import type { JSX } from 'solid-js';
import { Slider } from '../../components';
import { NumberField } from './NumberField';

export interface ValueSliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  neutral: number;
  /** Reads as percent: 0.5 is 50. */
  percent?: boolean;
  title?: string;
  onHold: () => void;
  onInput: (value: number) => void;
  onCommit: () => void;
  /** Typed, or put back to rest: the whole change at once. */
  onSet: (value: number) => void;
}

const decimalsOf = (step: number): number => (step >= 1 ? 0 : step >= 0.1 ? 1 : 2);

export function ValueSlider(props: ValueSliderProps): JSX.Element {
  return (
    <div class="creative-value">
      <span
        class="creative-value-label type-label"
        title={props.title}
        onDblClick={() => props.onSet(props.neutral)}
      >
        {props.label}
      </span>
      <Slider
        value={props.value}
        min={props.min}
        max={props.max}
        step={props.step}
        label={props.label}
        onActiveChange={active => {
          if (active) props.onHold();
        }}
        onInput={value => props.onInput(value)}
        onCommit={() => props.onCommit()}
      />
      <NumberField
        label={props.label}
        value={props.value}
        scale={props.percent ? 100 : 1}
        decimals={props.percent ? 0 : decimalsOf(props.step)}
        step={props.step}
        min={props.min}
        max={props.max}
        onCommit={value => props.onSet(value)}
      />
    </div>
  );
}
