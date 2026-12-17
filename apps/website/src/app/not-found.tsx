import { Button } from '@/components/Button';
import { Cross, Note } from '@/components/hand/Marks';

export default function NotFound() {
  return (
    <section className="container-x flex min-h-[70vh] flex-col items-start justify-center py-20">
      <p className="label">404</p>
      <h1 className="display-xl mt-4">
        <span className="relative inline-block">
          Cut.
          <Cross eager delay={0.3} weight={5} className="absolute inset-[6%] size-[88%]" />
        </span>
      </h1>
      <Note className="mt-2 text-[30px]" rotate={-3}>
        this page didn&rsquo;t make the edit
      </Note>
      <div className="mt-10">
        <Button href="/" size="lg">
          Back to the start
        </Button>
      </div>
    </section>
  );
}
