/**
 * New project: the format picker, footage deciding the shape until the person does, and what
 * is handed to the shell. Focus and Escape are covered in dialog-focus.test.tsx.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { NewProjectStart } from './HomeStart.js';
import { NewProjectDialog } from './NewProjectDialog.js';

const FORMAT_KEY = 'framepilot.newProjectFormat';

function open(start?: NewProjectStart) {
  const onConfirm = vi.fn();
  const onClose = vi.fn();
  render(<NewProjectDialog open start={start} onConfirm={onConfirm} onClose={onClose} />);
  return { onConfirm, onClose };
}

const clip = (name = 'city_walk.mp4', type = 'video/mp4'): File => new File(['x'], name, { type });
const shape = (name: RegExp): HTMLElement => screen.getByRole('radio', { name });
const checkedShape = (): string | null =>
  screen.getByRole('radio', { checked: true }).getAttribute('data-shape');
const create = (): void => {
  fireEvent.click(screen.getByRole('button', { name: 'Create project' }));
};
const choose = (label: string, option: RegExp): void => {
  fireEvent.click(screen.getByRole('combobox', { name: label }));
  fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: option }));
};

/** The browser has read the footage's size (jsdom never does). */
function footageRead(width: number, height: number): void {
  const video = document.querySelector('video.new-project-picture')!;
  Object.defineProperties(video, { videoWidth: { value: width }, videoHeight: { value: height } });
  fireEvent.loadedMetadata(video);
}

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => 'blob:footage');
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => localStorage.clear());

describe('NewProjectDialog', () => {
  it('is ready to create as it opens: a name, vertical 1080p, 30 fps', () => {
    const { onConfirm, onClose } = open();
    create();
    expect(onConfirm).toHaveBeenCalledWith({
      name: 'Untitled project',
      resolution: { width: 1080, height: 1920 },
      fps: 30,
      files: [],
    });
    expect(onClose).toHaveBeenCalled();
  });

  it('will not create a project without a name', () => {
    const { onConfirm } = open();
    fireEvent.change(screen.getByRole('textbox', { name: 'Project name' }), {
      target: { value: '   ' },
    });
    create();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('creates the shape, size and rate picked', () => {
    const { onConfirm } = open();
    fireEvent.click(shape(/^Horizontal/));
    choose('Size', /^4K/);
    choose('Frame rate', /^25 fps/);
    create();
    expect(onConfirm).toHaveBeenCalledWith(
      expect.objectContaining({ resolution: { width: 3840, height: 2160 }, fps: 25 }),
    );
  });

  it('keeps the size step when the shape changes', () => {
    const { onConfirm } = open({ shape: '16:9' });
    choose('Size', /^4K/);
    fireEvent.click(shape(/^Square/));
    create();
    expect(onConfirm).toHaveBeenCalledWith(
      expect.objectContaining({ resolution: { width: 2160, height: 2160 } }),
    );
  });

  it('opens on the shape picked on the home screen', () => {
    open({ shape: '1:1' });
    expect(checkedShape()).toBe('1:1');
  });

  it('remembers the last format for the next project', () => {
    localStorage.setItem(
      FORMAT_KEY,
      JSON.stringify({ shape: '16:9', resolution: { width: 1920, height: 1080 }, fps: 24 }),
    );
    const { onConfirm } = open();
    expect(checkedShape()).toBe('16:9');
    fireEvent.click(shape(/^Portrait/));
    create();
    expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({ fps: 24 }));
    expect(JSON.parse(localStorage.getItem(FORMAT_KEY)!)).toMatchObject({
      shape: '4:5',
      resolution: { width: 1080, height: 1350 },
    });
  });

  it('moves the shape with the arrow keys, wrapping round', () => {
    open({ shape: '9:16' });
    fireEvent.keyDown(shape(/^Vertical/), { key: 'ArrowRight' });
    expect(checkedShape()).toBe('4:5');
    expect(document.activeElement).toBe(shape(/^Portrait/));
    fireEvent.keyDown(shape(/^Portrait/), { key: 'ArrowLeft' });
    fireEvent.keyDown(shape(/^Vertical/), { key: 'ArrowLeft' });
    expect(checkedShape()).toBe('custom');
  });

  it('takes a custom size and refuses one that cannot be exported', () => {
    const { onConfirm } = open();
    fireEvent.click(shape(/^Custom/));
    const width = screen.getByRole('textbox', { name: 'Width' });
    fireEvent.change(width, { target: { value: '1999px' } });
    expect((width as HTMLInputElement).value).toBe('1999');
    expect(screen.getByRole('alert').textContent).toContain('even');
    create();
    expect(onConfirm).not.toHaveBeenCalled();

    fireEvent.change(width, { target: { value: '1998' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Height' }), {
      target: { value: '1080' },
    });
    create();
    expect(onConfirm).toHaveBeenCalledWith(
      expect.objectContaining({ resolution: { width: 1998, height: 1080 } }),
    );
  });
});

describe('NewProjectDialog with footage', () => {
  it('names the project after the footage and takes its shape', () => {
    const file = clip();
    const { onConfirm } = open({ files: [file] });
    footageRead(3840, 2160);
    expect(checkedShape()).toBe('16:9');
    create();
    // The shape is the footage's; the size stays the one projects are cut in.
    expect(onConfirm).toHaveBeenCalledWith({
      name: 'city walk',
      resolution: { width: 1920, height: 1080 },
      fps: 30,
      files: [file],
    });
  });

  it('leaves a shape the person picked alone, and offers to match instead', () => {
    open({ shape: '9:16', files: [clip()] });
    footageRead(1920, 1080);
    expect(checkedShape()).toBe('9:16');
    expect(screen.getByRole('status').textContent).toContain('1920 × 1080');

    fireEvent.click(screen.getByRole('button', { name: 'Match footage' }));
    expect(checkedShape()).toBe('16:9');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('uses the footage’s own pixels when its shape is no preset', () => {
    const { onConfirm } = open({ files: [clip()] });
    footageRead(1998, 1080);
    expect(checkedShape()).toBe('custom');
    create();
    expect(onConfirm).toHaveBeenCalledWith(
      expect.objectContaining({ resolution: { width: 1998, height: 1080 } }),
    );
  });

  it('adds more by dropping, once each, and leaves one out', () => {
    const { onConfirm } = open({ files: [clip('a.mp4')] });
    const dialog = screen.getByRole('dialog');
    const second = clip('b.mp4');
    fireEvent.drop(dialog, { dataTransfer: { types: ['Files'], files: [second] } });
    fireEvent.drop(dialog, { dataTransfer: { types: ['Files'], files: [second] } });
    expect(screen.getAllByRole('listitem')).toHaveLength(2);

    fireEvent.click(screen.getByRole('button', { name: 'Leave out a.mp4' }));
    create();
    expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({ files: [second] }));
  });

  it('keeps a name the person typed', () => {
    open();
    const name = screen.getByRole('textbox', { name: 'Project name' }) as HTMLInputElement;
    fireEvent.change(name, { target: { value: 'My film' } });
    fireEvent.change(screen.getByTestId('new-project-footage-input'), {
      target: { files: [clip()] },
    });
    expect(name.value).toBe('My film');
  });

  it('says what it left out', () => {
    open({ files: [clip(), clip('notes.pdf', 'application/pdf')] });
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByRole('alert').textContent).toContain('notes.pdf');
  });

  it('is not closed by a text selection that ends outside it', () => {
    const { onClose } = open({ files: [clip()] });
    const backdrop = screen.getByRole('presentation');
    fireEvent.pointerDown(screen.getByRole('textbox', { name: 'Project name' }));
    fireEvent.click(backdrop);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.pointerDown(backdrop);
    fireEvent.click(backdrop);
    expect(onClose).toHaveBeenCalled();
  });
});
