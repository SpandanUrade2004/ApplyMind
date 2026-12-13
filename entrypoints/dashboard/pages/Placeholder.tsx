export function Placeholder({ title, week }: { title: string; week: number }) {
  return (
    <div>
      <h1 className="text-2xl font-semibold">{title}</h1>
      <p className="mt-2 text-sm text-muted-foreground">Planned for week {week}.</p>
    </div>
  );
}
