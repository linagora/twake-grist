# Stories

The tests and some comments name the stories of Grist in Drive by an id. The people are fictional: alice owns the document A; bob, erin, frank and gina are her colleagues; Team is a shared drive where frank writes and gina reads; Marketing is a group of the organization.

## Create

- C1: alice creates a Grist document from a folder of her Drive: she owns it, its pointer lands in that folder.
- C2: alice creates it in Team: the pointer is in Team, frank becomes editor and gina viewer, through the drive.
- C4: alice creates a document in Grist itself: its pointer lands in the Grist folder of her Drive.

## Open

- O1: bob clicks his pointer in Drive: Grist opens the document, with the Twake bar, without another sign-in.
- O3: bob's access was just taken away and his pointer is still there: Grist refuses to open the document.

## Share

- P1: alice shares A with bob: bob gets the access and a pointer in the Grist folder of his Drive.
- P7: alice takes bob's access away: his pointer leaves his Drive.
- P9: bob, an editor, opens the share dialog: he reads every access, and changes none.
- P14: alice types in the share dialog: the groups of her organization come first, then her contacts.
- I2: carol, shared with before she has an account, gets one: the document and its pointer are hers without her opening Grist.

## Groups

- G1: alice shares A with Marketing: one line for the group with its number of members; every member gets the access and a pointer.
- G2: someone joins Marketing: she gets A without a gesture of alice.
- G3: erin leaves Marketing: she loses A.
- G6: alice makes Marketing editors: every member becomes editor.
- G7: alice takes Marketing away: the members with no other access lose A.
- G8: the administrator deletes Marketing: as G7, and the line leaves the share dialog.
- G10: alice shares with a contact group of her own: not supported.

## Shared drives

- S1: alice moves A into Team: frank becomes editor, gina viewer.
- S2: bob reads A and is a member of Team; alice moves A into Team: bob keeps one pointer, the one in Team.
- S3: alice takes A out of Team to her Drive: frank and gina lose what the drive gave them.
- S4: bob joins Team with write: he becomes editor of every document of the drive.
- S5: frank leaves Team: he loses A, unless he has an access of his own.
- S6: gina goes from read to write in Team: she becomes editor of A.
- S8: alice opens the share dialog of A in Team: her accesses, and the members of Team read only.
- S11: bob, an editor of A, moves his pointer into Team: refused, only an owner brings a document into a drive.
- S12: alice moves A from Team to another drive: the members of Team lose it, those of the other drive get it.
- S14: frank, who writes in Team and edits A, takes A out of Team: refused, the pointer goes back.

## Rename, trash, copy

- R1: alice renames A in Grist: every pointer takes the new name.
- R2: bob, an editor, renames his pointer in Drive: the document and every pointer take the name.
- T1: alice trashes her pointer: A goes to the trash of Grist, the pointers of the others leave.
- T2: alice restores it: A and the pointers come back.
- M5: alice copies her pointer in Drive: a copy of A she owns, without its shares.
- M6: bob, a viewer, copies his pointer: as M5, bob owns the copy.

## Settings

- K1: the language of Grist is the one of the Workplace of the person.
- K4: the theme of Grist follows hers in the Workplace, dark included.
- K5: an automatic theme follows the one of her system.
- K7: Grist does not show where it chooses the language and the theme: they are chosen in the Workplace.

## Recovery

- F4: an event lost, the night pass of the side service brings the pointers back in line with the accesses of Grist.
