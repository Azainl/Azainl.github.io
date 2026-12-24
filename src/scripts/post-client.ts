import { initCodeBlocks } from './post-code-blocks';
import { initTableOfContents } from './post-toc';
import { initPostActions } from './post-actions';
import './imageLightbox';
import { onPageLoad } from './lifecycle';

onPageLoad(() => {
  initCodeBlocks();
  initTableOfContents();
  initPostActions();
});
