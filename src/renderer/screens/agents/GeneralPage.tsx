/**
 * Agents › General: everything about agents that is not one subagent profile.
 *
 *   Explorer        its model (Off until one is picked) and whether it returns code ranges
 *   Helper models   chat names, review, file summaries and Smart Auto (its complexity model and the model for
 *                   each complexity range), each under the switch that uses it (the child rows fold away while
 *                   the switch is off)
 *   Subagents       how many run at once, images to the parent, blocking the providers' own agent tools
 *   Messaging       agent-to-agent messages
 *
 * Every change is posted at once and shows when the engine echoes it.
 */
import { createMemo, createSignal, onCleanup, type JSX } from 'solid-js';
import { bridge, post } from '../../bridge';
import { Button, IconButton, ModelPicker, Slider } from '../../components';
import { viewState } from '../../store';
import { agentsScreenRow, type SettingRow } from '../settings/catalog';
import { SettingRows } from '../settings/SettingControls';
import { relativeTime } from '../stats/format';
import { agentRow, effortSpeedRows, modelChoiceRows, withModel } from './rows';

function SectionHeading(props: { title: string; note?: string }): JSX.Element {
  return (
    <div class="ag-section-head">
      <h2 class="ag-section-heading">{props.title}</h2>
      {props.note && <p class="ag-section-note type-caption">{props.note}</p>}
    </div>
  );
}

type SmartAutoRank = (typeof viewState.smartAutoRanks)[number];

/** Two decimals, the precision the engine keeps. */
function formatComplexity(value: number): string {
  return value.toFixed(2);
}

/** Posts the ranks with only the fields the engine stores (withModel adds a speed that ranks do not have). */
function saveRanks(ranks: SmartAutoRank[]): void {
  post({
    type: 'saveSmartAutoRanks',
    ranks: ranks.map(rank => ({ model: rank.model, effort: rank.effort, upTo: rank.upTo })),
  });
}

/**
 * The Smart Auto ranges under the Smart Auto switch, simplest first (the engine keeps them sorted by upTo).
 * Each range is its model, then its "Up to" complexity and its effort. The last range takes everything harder,
 * so it has no "Up to". Rebuilt only when the number of ranges changes.
 */
function smartAutoRankRows(count: number): SettingRow[] {
  const ranks = () => viewState.smartAutoRanks ?? [];
  const isLast = (index: number) => index === ranks().length - 1;
  const replaceRank = (index: number, next: SmartAutoRank) => {
    saveRanks(ranks().map((rank, position) => (position === index ? next : rank)));
  };
  const removeRank = (index: number) => {
    saveRanks(ranks().filter((_, position) => position !== index));
  };
  return Array.from({ length: count }, (_, index) => {
    const key = `agents:smartAutoRank${index}`;
    const rank = (): SmartAutoRank | undefined => ranks()[index];
    // The thumb's value while it is held; the saved value shows again once the engine echoes it.
    const [draggedUpTo, setDraggedUpTo] = createSignal<number | undefined>();
    const upTo = () => draggedUpTo() ?? rank()?.upTo ?? 1;
    const effortRow = effortSpeedRows({
      parent: key,
      model: () => rank()?.model,
      effort: () => rank()?.effort,
      speed: () => undefined,
      onEffort: effort => {
        const current = rank();
        if (current) replaceRank(index, { ...current, effort });
      },
      onSpeed: () => {},
    })[0];
    return [
      agentRow({
        key,
        label: `Range ${index + 1}`,
        get description() {
          if (ranks().length === 1) return 'Every message.';
          if (isLast(index)) return 'Everything harder.';
          return `Messages up to ${formatComplexity(upTo())} complexity.`;
        },
        parent: 'engine:smartAuto',
        control: () => (
          <div class="ag-rank-control">
            <ModelPicker
              variant="regular"
              smartAuto={false}
              placement="bottom-end"
              value={rank()?.model ?? ''}
              placeholder="Choose a model"
              title={`Smart Auto range ${index + 1}`}
              onChange={model => {
                const current = rank();
                if (current) replaceRank(index, withModel(current, model));
              }}
            />
            <IconButton
              icon="trash"
              label={`Remove range ${index + 1}`}
              size="small"
              onClick={() => removeRank(index)}
            />
          </div>
        ),
      }),
      agentRow({
        key: `${key}/upTo`,
        label: 'Up to',
        description: '0 is your simplest message, 1 your hardest.',
        parent: key,
        shown: () => !isLast(index),
        control: () => (
          <div class="ag-range">
            <Slider
              value={upTo()}
              min={0}
              max={1}
              step={0.01}
              label={`Range ${index + 1} up to`}
              valueText={formatComplexity(upTo())}
              onInput={setDraggedUpTo}
              onCommit={value => {
                const current = rank();
                if (current && value !== current.upTo) replaceRank(index, { ...current, upTo: value });
                setDraggedUpTo(undefined);
              }}
            />
            <span class="ag-range-readout type-mono">{formatComplexity(upTo())}</span>
          </div>
        ),
      }),
      effortRow,
    ];
  }).flat();
}

/** A new range splits the hardest one: midway between the range below it and 1, on the hardest range's model. */
function addSmartAutoRank(): void {
  const ranks = viewState.smartAutoRanks ?? [];
  const hardest = ranks[ranks.length - 1];
  if (!hardest) {
    const firstModel = viewState.models.find(item => item.enabled !== false)?.id;
    if (firstModel) saveRanks([{ model: firstModel, upTo: 1 }]);
    return;
  }
  const below = ranks[ranks.length - 2]?.upTo ?? 0;
  const midway = Math.round(((below + 1) / 2) * 100) / 100;
  const split = { model: hardest.model, effort: hardest.effort, upTo: midway };
  saveRanks([...ranks.slice(0, -1), split, { ...hardest, upTo: 1 }]);
}

/** "Trained on 412 messages · 2 days ago", with the error against guessing when the engine measured it. */
function complexityModelCaption(): string {
  const model = viewState.smartAutoModel;
  if (!model) return 'Not trained yet. It trains on your first Smart Auto message.';
  const parts = [`Trained on ${model.samples} ${model.samples === 1 ? 'message' : 'messages'}`];
  const trainedAt = Date.parse(model.trainedAt);
  if (Number.isFinite(trainedAt)) parts.push(relativeTime(trainedAt));
  if (typeof model.error === 'number' && typeof model.baselineError === 'number') {
    parts.push(`error ${model.error.toFixed(2)} vs ${model.baselineError.toFixed(2)} guessing`);
  }
  return parts.join(' · ');
}

export function GeneralPage(): JSX.Element {
  // Training runs in the engine; the next customizeState carries its result (or the old state when it failed).
  const [training, setTraining] = createSignal(false);
  const stopListening = bridge().onMessage(message => {
    if (message.type === 'customizeState') setTraining(false);
  });
  onCleanup(stopListening);
  const train = () => {
    setTraining(true);
    post({ type: 'trainSmartAuto' });
  };

  const explorerOn = () => !!viewState.explorerModel?.model;

  const explorerRows: SettingRow[] = [
    ...modelChoiceRows({
      key: 'agents:explorerModel',
      label: 'Explorer model',
      caption: 'Runs every explorer the main agent starts.',
      emptyCaption: 'The explorer is off until you pick a model.',
      noneLabel: 'Off',
      choice: () => viewState.explorerModel,
      onSave: explorerModel => post({ type: 'saveExplorerModel', explorerModel }),
    }),
    { ...agentsScreenRow('feature:agents.explorerRanges'), parent: 'agents:explorerModel', shown: explorerOn },
  ];

  const fixedHelperRows: SettingRow[] = [
    agentsScreenRow('engine:autoName'),
    ...modelChoiceRows({
      key: 'agents:nameModel',
      label: 'Name model',
      caption: 'Only sees your first message.',
      emptyCaption: 'None set, so each chat is named by its own model.',
      noneLabel: 'Same as the chat',
      parent: 'engine:autoName',
      choice: () => viewState.nameModel,
      onSave: nameModel => post({ type: 'saveNameModel', nameModel }),
    }),
    agentsScreenRow('engine:reviewAgent'),
    ...modelChoiceRows({
      key: 'agents:reviewModel',
      label: 'Review model',
      caption: 'Reads the working copy and checks every criterion.',
      emptyCaption: 'Pick a model, or each /job stops when it reaches review.',
      parent: 'engine:reviewAgent',
      choice: () => viewState.reviewModel,
      onSave: reviewModel => post({ type: 'saveReviewModel', reviewModel }),
    }),
    ...modelChoiceRows({
      key: 'agents:summaryModel',
      label: 'Summary model',
      caption: 'Summarises files the built-in outlines cannot read, and writes /summary compactions.',
      emptyCaption: 'Only needed for languages without a built-in outline.',
      noneLabel: 'None',
      choice: () => viewState.summaryModel,
      onSave: summaryModel => post({ type: 'saveSummaryModel', summaryModel }),
    }),
    agentsScreenRow('engine:smartAuto'),
    agentRow({
      key: 'agents:smartAutoModel',
      label: 'Complexity model',
      get description() {
        return training() ? 'Training on your past chats…' : complexityModelCaption();
      },
      parent: 'engine:smartAuto',
      control: () => (
        <Button variant="secondary" disabled={training()} onClick={train}>
          {training() ? 'Training…' : viewState.smartAutoModel ? 'Retrain' : 'Train'}
        </Button>
      ),
    }),
  ];
  const addRankRow = agentRow({
    key: 'agents:smartAutoAddRank',
    label: 'Add range',
    get description() {
      return viewState.smartAutoRanks?.length ? 'Splits the hardest range in two.' : 'Add a range to use Smart Auto.';
    },
    parent: 'engine:smartAuto',
    control: () => (
      <Button variant="secondary" icon="plus" onClick={addSmartAutoRank}>
        Add range
      </Button>
    ),
  });
  // The fixed rows keep their objects (and their mounted controls) when a range is added or removed.
  const rankCount = createMemo(() => viewState.smartAutoRanks?.length ?? 0);
  const rankRows = createMemo(() => smartAutoRankRows(rankCount()));
  const helperRows = () => [...fixedHelperRows, ...rankRows(), addRankRow];
  return (
    <section class="ag-page" aria-label="Agents">
      <header class="ag-page-header">
        <div class="ag-page-heading">
          <h1 class="ag-title">Agents</h1>
          <p class="ag-page-status">The explorer, helper models and how subagents run. Each profile has its own page.</p>
        </div>
      </header>

      <SectionHeading
        title="Explorer"
        note="A read-only subagent the main agent sends to search and read code. It returns only the answer, so the chat keeps its context small."
      />
      <SettingRows rows={explorerRows} />

      <SectionHeading title="Helper models" note="Small jobs outside the chat. A fast, cheap model is best for each." />
      <SettingRows rows={helperRows()} />

      <SectionHeading title="Subagents" note="How subagents run, whichever profile they use." />
      <SettingRows
        rows={[
          agentsScreenRow('feature:agents.maxParallel'),
          agentsScreenRow('feature:agents.imagesToParent'),
          agentsScreenRow('feature:agents.blockNativeAgents'),
        ]}
      />

      <SectionHeading title="Messaging" />
      <SettingRows
        rows={[
          agentsScreenRow('feature:agents.messaging'),
          agentsScreenRow('feature:agents.messaging.scope'),
          agentsScreenRow('feature:agents.messaging.showInChat'),
        ]}
      />
    </section>
  );
}
