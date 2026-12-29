The evidence has to be in proportion to the
   risk, as `working-rules.md` says under "Pull requests". That goes both ways:
   - Too little is a `major` finding, in the first changed file that still exists under `code/`: something that matters and can
     go wrong, and that no claim covers. A claim too vague to check, or one that this kind of proof cannot show. "No evidence
     needed" for a change that could break what a person sees or does, when the diff alone does not settle it.
   - A change to what is on a screen needs a picture of **the part that changed**, on the smallest screen the project supports, and
     scrolled to it. A picture of the top of a panel shows nothing about a row further down. Read in the test what is in view when
     it takes the picture. One picture may show several parts, and a test that measures that nothing overlaps or runs out of its box
     is as good. This is not asked for a text or a colour.
   - Never ask for more than the risk deserves. Name the cheapest proof that would catch the mistake. Do not ask for a new
     end-to-end test where a unit test, a test that exists or the diff itself settles it. "No evidence needed" is right for a colour,
     a text or a document.
   - A new slow test that proves nothing a cheaper one would not is a `minor` finding.
