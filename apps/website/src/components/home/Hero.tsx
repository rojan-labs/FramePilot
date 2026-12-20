import Link from 'next/link';
import { DownloadButton } from '@/components/DownloadButton';
import { Underline } from '@/components/hand/Marks';
import { EditorStage } from './EditorStage';

export function Hero({ monthly }: { monthly: string | null }) {
  return (
    <section className="relative pb-20 pt-10 sm:pb-28 sm:pt-14">
      <div className="container-x">
        <div className="flex flex-col gap-7 lg:flex-row lg:items-end lg:justify-between lg:gap-10">
          <h1 className="display-xl rise whitespace-nowrap">
            Say the{' '}
            <span className="relative inline-block">
              edit.
              <Underline
                eager
                delay={0.7}
                weight={5}
                className="absolute -bottom-[0.06em] left-[-2%] h-[0.16em] w-[100%]"
              />
            </span>
          </h1>

          <div className="rise max-w-[330px] lg:pb-3" style={{ animationDelay: '120ms' }}>
            <p className="lede">
              A desktop video editor with an agent on the timeline. Ask for the cut. Keep every clip.
            </p>
            <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-3">
              <DownloadButton size="lg" highlight />
              {monthly && (
                <Link href="/pricing" className="link-mark text-[14px]">
                  {monthly} a month
                </Link>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="mx-auto mt-8 max-w-[1160px] px-3 sm:mt-4 sm:px-6">
        <EditorStage />
      </div>
    </section>
  );
}
