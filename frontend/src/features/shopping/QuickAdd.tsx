// QuickAdd.tsx — «Добавить: строка = пункт…» (Л2 footer / Л3 expanded).
//
// One textarea, one button, and a question. Typing (or pasting) several lines makes several rows,
// each with its quantity tail parsed off; anything that looks like alcohol is OFFERED the flag and
// never given it silently, because that flag decides whose bill the bottle lands on at checkout.
//
// «несколько похожих строк — одно действие „Пометить все N"»: the suggestion is one control for
// the whole batch, not a question per line. Four bottles in a paste is one decision.

import { useMemo, useState } from "react";

import type { ItemDraft } from "../../api/shopping";
import { Button, Icon } from "../../components";
import { alcoholSuggestions } from "./alcoholHints";
import { itemsWord, pluralRu } from "../../lib/plural";
import { parseItemLines } from "./parseItemLine";

export interface QuickAddProps {
  /** The list's name — «Добавить в „Супермаркет"». */
  listName: string;
  /** True on an «алкоголь» list: rows are alcohol by default and nothing is asked. */
  listIsAlcohol: boolean;
  /** Send the batch. Resolves when the rows are on the server. */
  onAdd: (rows: ItemDraft[]) => Promise<void>;
  disabled?: boolean;
}

export function QuickAdd({ listName, listIsAlcohol, onAdd, disabled = false }: QuickAddProps) {
  const [text, setText] = useState("");
  // Two answers, not one: `flagged` is «да, алко», `dismissed` is «нет». A row the person said no
  // to must stop being asked about — without the second set, «Нет» either does nothing or has to
  // lie by flagging.
  const [flagged, setFlagged] = useState<Set<number>>(new Set());
  const [dismissed, setDismissed] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);

  const parsed = useMemo(() => parseItemLines(text), [text]);
  // On an «алкоголь» list there is nothing to ask: every row is alcohol, and the flag comes off a
  // row afterwards if it should not be.
  const suggested = useMemo(
    () => (listIsAlcohol ? [] : alcoholSuggestions(parsed)),
    [parsed, listIsAlcohol],
  );
  const unanswered = suggested.filter((index) => !flagged.has(index) && !dismissed.has(index));

  async function submit() {
    if (parsed.length === 0 || busy) return;
    setBusy(true);
    try {
      await onAdd(
        parsed.map((row, index) => ({
          title: row.title,
          qty_text: row.qty_text,
          // Omitted on an alcohol list so the SERVER applies the list's default — the inheritance
          // rule lives in one place, and it is not this one.
          ...(listIsAlcohol ? {} : { is_alcohol: flagged.has(index) }),
        })),
      );
      setText("");
      setFlagged(new Set());
      setDismissed(new Set());
    } catch {
      // The caller has already surfaced the failure. What matters here is that the textarea is
      // NOT cleared: eight lines typed in a shop are gone for good if this clears on a request
      // that never landed. (Swallowed rather than rethrown so the tap does not also raise an
      // unhandled rejection.)
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="shop-add">
      <label className="label" htmlFor="quick-add">
        {`Добавить в «${listName}»`}
      </label>
      <textarea
        id="quick-add"
        className="input"
        rows={text.includes("\n") ? 4 : 1}
        value={text}
        placeholder="Добавить: строка = пункт…"
        onChange={(e) => {
          setText(e.target.value);
          // The answers were about the OLD lines; keeping them would flag (or silence) whatever
          // now sits at those indexes.
          setFlagged(new Set());
          setDismissed(new Set());
        }}
        disabled={disabled || busy}
      />
      <span className="hint">Каждая строка станет пунктом. «×6» и «1 кг» — количество.</span>

      {parsed.length > 0 ? (
        <ul className="shop-preview" aria-label="Что добавится">
          {parsed.map((row, index) => (
            <li key={`${row.title}-${index}`} className={flagged.has(index) ? "is-alcohol" : undefined}>
              <span className="nm">
                {row.title}
                {row.qty_text ? <span className="shop-qty"> {row.qty_text}</span> : null}
              </span>
              {listIsAlcohol || flagged.has(index) ? (
                <span className="tag tag-alcohol">алко</span>
              ) : (
                <span className="t-caption">добавится</span>
              )}
            </li>
          ))}
        </ul>
      ) : null}

      {unanswered.length > 0 ? (
        <div className="shop-suggest" role="status">
          <Icon name="info" size={15} />
          <span className="txt">
            {unanswered.length === 1
              ? `«${parsed[unanswered[0]].title}» похоже на алкоголь — пометить?`
              : `${unanswered.length} ${pluralRu(unanswered.length, "строка похожа", "строки похожи", "строк похожи")} на алкоголь — пометить?`}
          </span>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setFlagged(new Set([...flagged, ...unanswered]))}
          >
            {unanswered.length === 1 ? "Да, алко" : `Пометить все ${unanswered.length}`}
          </Button>
          {/* «Нет» records an answer too — it stops the question without flagging anything. */}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setDismissed(new Set([...dismissed, ...unanswered]))}
          >
            Нет
          </Button>
        </div>
      ) : null}

      <Button
        variant="primary"
        disabled={parsed.length === 0 || disabled || busy}
        onClick={() => void submit()}
      >
        {busy
          ? "Добавляем…"
          : parsed.length > 1
            ? `Добавить ${parsed.length} ${itemsWord(parsed.length)}`
            : "Добавить"}
      </Button>
    </div>
  );
}

export default QuickAdd;
