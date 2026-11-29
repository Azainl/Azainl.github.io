import { initCodeBlocks } from './post-code-blocks';
import { initPostActions } from './post-actions';
import { initTableOfContents } from './post-toc';
import { onPageLoad } from './lifecycle';

onPageLoad(() => {
  initCodeBlocks();
  initTableOfContents();
  initPostActions();
});
