import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { KeptLine } from './KeptLine.tsx';

describe('whether the game is kept', () => {
  it('says nothing until the host has', () => {
    const { container } = render(<KeptLine kept={null} onSignIn={vi.fn()} />);
    expect(container.textContent).toBe('');
  });

  it('tells a signed-in player, and offers them no sign-in', () => {
    render(<KeptLine kept onSignIn={vi.fn()} />);
    expect(screen.getByText(/Games you finish here are kept/)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('offers sign-in to one who is not', () => {
    const onSignIn = vi.fn();
    render(<KeptLine kept={false} onSignIn={onSignIn} />);
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(onSignIn).toHaveBeenCalledOnce();
  });

  it('never says a game was kept to someone who signed in after it ended', () => {
    render(<KeptLine kept ended={false} onSignIn={vi.fn()} />);
    expect(screen.getByText(/This game was not kept, but your next one here will be/)).toBeTruthy();
  });

  it('says so of a game that was', () => {
    render(<KeptLine kept ended onSignIn={vi.fn()} />);
    expect(screen.getByText('This game is kept for your friends’ leaderboard.')).toBeTruthy();
  });
});
