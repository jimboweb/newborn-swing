---
code: T17
title: Sizing pictures
branch: trunk
ordinal: 19
session: "9"
needs: []
keywords: [image, img, width, height, auto, size, stretched, squashed, proportions, aspect ratio, pixels]
video_url: null
video_seconds: null
starter:
  index.html: |
    <!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="utf-8">
      <title>Blue Door Diner</title>
      <link rel="stylesheet" href="style.css">
    </head>
    <body>

      <img class="logo" src="/img/blue-door-logo.svg" alt="The Blue Door Diner sign">

      <h1>Blueberry pancakes</h1>
      <p>Three big pancakes with warm blueberries and maple syrup.</p>

      <img class="dish" src="/img/pancakes.svg"
           alt="A stack of three pancakes with blueberries and syrup">

    </body>
    </html>
  style.css: |
    body {
      font-family: Verdana, sans-serif;
      font-size: 18px;
      padding: 20px;
    }

    .logo {
      width: 300px;
      height: 300px;
    }
---

## Goal

You can make a picture the size you want without squashing it.

## A picture turns up with a size already

Every image file knows how many pixels wide and tall it is. Nobody has to tell it — the
number is inside the file. When you write an `<img>` tag and say nothing else, the
browser draws the picture at exactly that size.

That is why a photo straight off a phone lands on a page absolutely enormous. The phone
took it four thousand pixels wide, and the browser believes it.

The two pictures in the starter are different sizes and different shapes:

- the logo is **600 wide and 200 tall** — three times wider than it is tall
- the pancakes are **1200 wide and 900 tall** — wider than tall, but only slightly

Neither of those is the size you want on the page. So you say what you want instead.

## One number is enough

```css
.dish {
  width: 400px;
}
```

You gave the width. The browser works out the height on its own, and it keeps the
proportions while it does it.

This is a photocopier set to 50%. You do not tell the photocopier the new width *and*
the new height — you say how big, and both directions come down together. The thing
that comes out is the same shape as the thing that went in.

So a 1200 × 900 picture told to be 400 wide comes out 300 tall. You never had to know
that. The browser did the arithmetic.

## Two numbers is a promise

```css
.logo {
  width: 300px;
  height: 300px;
}
```

Now you have not asked for a size. You have described an exact shape: a square.

The browser will do it. It does not know the picture is a sign three times wider than it
is tall, it does not know what the picture is *of*, and it will never warn you. It will
crush 600 × 200 into a 300 × 300 box and hand it back squashed.

This is the whole of how pictures end up stretched on real websites. Somebody set both
numbers and only checked one of them.

You *can* set both correctly — 600 × 200 at 300 wide is 100 tall, so `width: 300px;
height: 100px;` looks fine. But you had to do maths to get there, and the day somebody
swaps in a new logo of a different shape, your maths is silently wrong again.

## The word that fixes it

```css
.logo {
  width: 300px;
  height: auto;
}
```

`height: auto` means **you work it out**. It hands the height back to the browser.

Deleting the `height` line does exactly the same thing, because `auto` is what the
browser was already doing before you interfered. Writing it out is a note to the next
person — and to you in three weeks — saying *I know there is no height here, and
that is deliberate.*

## Which one should you set?

The width, nearly always. Pages scroll down, not sideways, so width is the measurement
that has to fit and height is the one that can be whatever it needs to be.

Set the height instead when a row of pictures has to line up along the top and bottom —
a strip of sponsor logos, say, where they are all different shapes and what matters is
that they are all the same height. Then you set `height` and let `width: auto` sort
itself out. Same idea, other way round.

## Now you fix this

Both pictures in the starter are wrong, in opposite directions. Predict what each one
looks like before you press Try it.

1. **The logo** has `width: 300px` and `height: 300px`. The file is three times wider
   than it is tall, so it is about to be crushed into a square. Keep it 300 wide, but
   let the browser choose the height.
2. **The pancakes** have no size rule at all, so the browser draws them at their full
   1200 pixels and they run off the right-hand side of the page. Give the picture a
   width that fits — somewhere around 400px — and *only* a width.

## Self-check

- Cover the words with your hand and look at just the pictures. Does each one look like
  the real thing, rather than stretched tall or squashed flat?
- Does any rule of yours set a `width` and a `height` on the same picture? If it does,
  did you actually mean to promise that shape?
- Is anything sticking out past the right-hand edge of the page?
