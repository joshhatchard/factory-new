import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { copyDetails } from '@/lib/calls';

// Sits beside a red error. Copies the full technical detail behind it.
export function CopyDetails({ message }: { message: string }) {
  const [copied, setCopied] = useState('');
  return (
    <Button variant="link" size="sm" className="ml-1 h-auto p-0 align-baseline text-xs"
      onClick={() => copyDetails(message).then(() => setCopied(message), () => setCopied(''))}>
      {copied === message ? 'Copied' : 'Copy details'}
    </Button>
  );
}
