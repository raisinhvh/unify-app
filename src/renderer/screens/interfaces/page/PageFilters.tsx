/** The row of filters under a page's header. Choosing one also runs the workflows that use it (PageModel.setFilter). */
import { resolveRange, type PageFilter } from '@engine/unify/interfacePage';
import { Index, Show, type JSX } from 'solid-js';
import { Select, type SelectOption } from '../../../components';
import { dateValue, formatDate } from './format';
import type { PageModel } from './model';

function rangeLabel(value: string): string {
  const range = resolveRange(value);
  if (!range) {
    return value;
  }
  if (value.endsWith('d')) {
    return range.days === 1 ? 'Yesterday' : `Last ${range.days} days`;
  }
  return `${formatDate(dateValue(range.start)!)} to ${formatDate(dateValue(range.last)!)}`;
}

function optionsOf(filter: PageFilter, value: string): SelectOption[] {
  if (filter.type === 'select') {
    return filter.options;
  }
  // A page can start with a range that is not one of its presets.
  const values = new Set([...filter.options.map(days => `${days}d`), filter.value, value]);
  return [...values].map(option => ({
    value: option,
    label: rangeLabel(option),
  }));
}

export function PageFilters(props: { model: PageModel }): JSX.Element {
  return (
    <Show when={props.model.page().filters.length}>
      <div class="page-filters" role="group" aria-label="Filters">
        <Index each={props.model.page().filters}>
          {filter => (
            <div class="page-filter">
              <span class="page-filter-label type-caption">{filter().label}</span>
              <Select
                class="page-filter-select"
                title={filter().label}
                value={props.model.filters()[filter().id]}
                options={optionsOf(filter(), props.model.filters()[filter().id])}
                onChange={value => props.model.setFilter(filter().id, value)}
              />
            </div>
          )}
        </Index>
      </div>
    </Show>
  );
}
