'use client';

import { Moon, Sun } from 'lucide-react';
import { useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/tooltip';
import { followSystem, setTheme } from '@/lib/theme';

export function ThemeToggle() {
  function toggle() {
    setTheme(document.documentElement.classList.contains('dark') ? 'light' : 'dark');
  }
  useEffect(followSystem, []);
  return (
    <Tooltip label="Light or dark">
      <Button variant="ghost" size="icon" onClick={toggle} aria-label="Toggle dark mode">
        <Sun className="hidden dark:block" />
        <Moon className="dark:hidden" />
      </Button>
    </Tooltip>
  );
}
