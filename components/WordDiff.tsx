// Before/after wording of one bullet (section 11.8).
import { diffWordsWithSpace } from 'diff';

export function WordDiff({ before, after }: { before: string; after: string }) {
  return (
    <p className="leading-relaxed">
      {diffWordsWithSpace(before, after).map((part, i) =>
        part.added ? (
          <ins key={i} className="rounded-sm bg-filled-tint text-filled no-underline">
            {part.value}
          </ins>
        ) : part.removed ? (
          <del key={i} className="rounded-sm bg-needs-tint text-needs">
            {part.value}
          </del>
        ) : (
          <span key={i}>{part.value}</span>
        ),
      )}
    </p>
  );
}
