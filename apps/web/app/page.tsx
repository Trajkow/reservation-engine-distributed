import { CalendarCheck2, CircleCheck, Search } from "lucide-react";
import { HomeActions } from "@/components/home-actions";

const STEPS = [
  { icon: Search, title: "Find", text: "Browse Providers and see what they offer." },
  { icon: CalendarCheck2, title: "Pick", text: "Choose Services and a time that works for you." },
  { icon: CircleCheck, title: "Done", text: "Get an instant confirmation or a short hold." },
];

export default function Home() {
  return (
    <div className="mx-auto flex max-w-3xl flex-col items-center gap-10 py-12 text-center md:py-20">
      <div className="flex flex-col items-center gap-4">
        <p className="text-subhead font-semibold text-accent-link">Reservations, made simple</p>
        <h1 className="text-large-title text-[2.5rem] md:text-[4rem] md:leading-[1.05]">
          Book the time you need.
          <span className="block text-muted-foreground">Nothing you don&apos;t.</span>
        </h1>
        <p className="max-w-xl text-lg text-foreground/80">
          Browse Providers and book a time that works, or set up your own Services and let Consumers book you.
        </p>
      </div>
      <HomeActions />
      <ul className="mt-4 grid w-full gap-3 sm:grid-cols-3">
        {STEPS.map((s) => (
          <li key={s.title} className="glass flex flex-col items-center gap-2 rounded-[22px] p-5">
            <span className="flex size-10 items-center justify-center rounded-full bg-primary text-primary-foreground">
              <s.icon className="size-5" aria-hidden />
            </span>
            <p className="text-headline">{s.title}</p>
            <p className="text-subhead text-foreground/80">{s.text}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}
