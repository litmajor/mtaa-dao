// Canonical primitives (prefer these)
export { Button } from './button';
// keep variant helpers/types available for compatibility
export { buttonVariants } from './button-design';
export type { ButtonProps } from './button-design';

export { Card } from './card';

export { Input } from './input';

export { Surface } from './surface';
export { Stack } from './stack';

export { Badge, badgeVariants } from './badge';
export type { BadgeProps } from './badge';

export { Icon } from './icon-design';
export type { IconProps } from './icon-design';

export { Spinner } from './spinner-design';
export type { SpinnerProps } from './spinner-design';

// Compound Components (Week 3)
export { Select } from './select-design';
export type { SelectProps, SelectOption } from './select-design';

export { Modal } from './modal-design';
export type { ModalProps } from './modal-design';

export { Tabs, TabsList, TabsTrigger, TabsContent, useTabs } from './tabs-design';
export type { TabsProps, TabsListProps, TabsTriggerProps, TabsContentProps } from './tabs-design';

export { Dropdown, DropdownItem, DropdownDivider, DropdownLabel } from './dropdown-design';
export type { DropdownProps, DropdownItemProps, DropdownDividerProps, DropdownLabelProps } from './dropdown-design';

export { Popover, PopoverBody, PopoverHeader } from './popover-design';
export type { PopoverProps, PopoverBodyProps, PopoverHeaderProps } from './popover-design';

export { ToastProvider, useToast, ToastItem } from './toast-design';
export type { ToastType, Toast } from './toast-design';

// Logo components
export { Logo, AnimatedLogo, HeroLogo } from './logo';
export type { LogoSize, LogoVariant } from './logo';

// Radix UI & Shadcn Components (existing)
export { 
  Alert,
  AlertDescription,
  AlertTitle,
} from './alert';

export { Accordion, AccordionItem, AccordionTrigger, AccordionContent } from './accordion';
export { AlertDialog, AlertDialogTrigger, AlertDialogContent, AlertDialogHeader, AlertDialogFooter, AlertDialogTitle, AlertDialogDescription, AlertDialogAction, AlertDialogCancel } from './alert-dialog';
export { AspectRatio } from './aspect-ratio';
export { Avatar, AvatarImage, AvatarFallback } from './avatar';
export { Breadcrumb, BreadcrumbList, BreadcrumbItem, BreadcrumbLink, BreadcrumbPage, BreadcrumbSeparator } from './breadcrumb';
export { Calendar } from './calendar';
export { CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from './card';
export { Carousel, CarouselContent, CarouselItem, CarouselPrevious, CarouselNext } from './carousel';
export { Checkbox } from './checkbox';
export { Collapsible, CollapsibleTrigger, CollapsibleContent } from './collapsible';
export { Command, CommandDialog, CommandInput, CommandList, CommandEmpty, CommandGroup, CommandItem, CommandSeparator, CommandShortcut } from './command';
export { ContextMenu, ContextMenuTrigger, ContextMenuContent, ContextMenuItem, ContextMenuCheckboxItem, ContextMenuRadioItem, ContextMenuLabel, ContextMenuSeparator, ContextMenuShortcut, ContextMenuSub, ContextMenuSubContent, ContextMenuSubTrigger, ContextMenuPortal } from './context-menu';
export { Dialog, DialogTrigger, DialogContent, DialogHeader, DialogFooter, DialogTitle, DialogDescription } from './dialog';
export { Drawer, DrawerTrigger, DrawerClose, DrawerContent, DrawerHeader, DrawerFooter, DrawerTitle, DrawerDescription } from './drawer';
export { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuCheckboxItem, DropdownMenuRadioItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuGroup, DropdownMenuPortal, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from './dropdown-menu';
export { Form, FormField, FormItem, FormLabel, FormControl, FormDescription, FormMessage } from './form';
export { HoverCard, HoverCardTrigger, HoverCardContent } from './hover-card';
export { Label } from './label';
export { Menubar, MenubarMenu, MenubarTrigger, MenubarContent, MenubarItem, MenubarSeparator, MenubarLabel, MenubarCheckboxItem, MenubarRadioGroup, MenubarRadioItem, MenubarPortal, MenubarSub, MenubarSubContent, MenubarSubTrigger, MenubarShortcut, MenubarGroup } from './menubar';
export { NavigationMenu, NavigationMenuList, NavigationMenuItem, NavigationMenuContent, NavigationMenuTrigger, NavigationMenuLink, NavigationMenuViewport } from './navigation-menu';
export { Pagination, PaginationContent, PaginationItem, PaginationLink, PaginationEllipsis, PaginationNext, PaginationPrevious } from './pagination';
// Popover (kept above from './popover-design')
export { Progress } from './progress';
export { RadioGroup, RadioGroupItem } from './radio-group';
export { Resizable, ResizableHandle, ResizablePanel } from './resizable';
export { ScrollArea, ScrollBar } from './scroll-area';
// Select (kept above from './select-design')
export { Separator } from './separator';
export { Sheet, SheetTrigger, SheetClose, SheetContent, SheetHeader, SheetFooter, SheetTitle, SheetDescription, SheetPortal, SheetOverlay } from './sheet';
export { Skeleton } from './skeleton';
export { Money } from './money';
export type { MoneyProps } from './money';
export { FinancialContext, FinancialFreshness } from './financial-context';
export type { FinancialContextProps, FinancialScope } from './financial-context';
export {
  EmptyState,
  ErrorState,
  LoadingState,
  PartialState,
  StaleState,
  GatedState,
  UnauthorizedState,
  SuccessState,
  StatusBadge,
  TransferTimeline,
} from './fintech-states';
export { Switch } from './switch';
export { Table, TableHeader, TableBody, TableFooter, TableHead, TableRow, TableCell, TableCaption } from './table';
// Tabs (kept above from './tabs-design')
export { Textarea } from './textarea';
// Toast (kept above from './toast-design')
export { Toggle } from './toggle';
export { ToggleGroup, ToggleGroupItem } from './toggle-group';
export { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider } from './tooltip';

